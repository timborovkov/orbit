import { and, desc, eq, isNotNull, ne, or, type SQL, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { extractEmailAddress } from '@/lib/runtime/email/headers';
import { EMAIL_ACTOR } from '@/lib/runtime/email/settings';
import { PEOPLE_INTRODUCE, PEOPLE_SEARCH } from '@/lib/runtime/introductions/types';
import { EMAIL_SEND_ACTION } from '@/lib/runtime/outbound/types';
import type { OutboundProposal } from '@/lib/runtime/sessions/types';
import { actionIntents, emailMessages, outboundActions } from '@/lib/schema';

type Message = typeof emailMessages.$inferSelect;

/** Follow-ups from before sessions are keyed by their commitment and stay outside these rules. */
const answersMessage = sql`${actionIntents.idempotencyKey} LIKE 'email.send:%'`;

/**
 * People and introduction lookups read what others told the agent, so an answer written after one
 * always waits for an administrator, for the whole thread.
 */
async function followsIntroductionWork(tx: Tx, message: Message) {
  const [row] = await tx.execute<{ found: boolean }>(sql`
    select exists (
      select 1 from email_messages m join simulation_runs r on r.id = m.run_id
      where m.agent_id = ${message.agentId} and m.thread_id = ${message.threadId}
        and (r.introduction_work or r.tool_flow = 'introductions')
    ) or exists (
      select 1 from action_intents i
      where i.agent_id = ${message.agentId} and i.session_id is not null
        and i.action_type in (${PEOPLE_SEARCH}, ${PEOPLE_INTRODUCE})
        and i.created_at >= (
          select min(coalesce(m.ingested_at, m.received_at)) from email_messages m
          where m.agent_id = ${message.agentId} and m.thread_id = ${message.threadId})
    ) as found`);
  return Boolean(row?.found);
}

/** The newest message from the same person in the thread, when the agent received one since. */
async function newerMessage(tx: Tx, message: Message, within?: SQL) {
  const [newer] = await tx
    .select({ id: emailMessages.id })
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.agentId, message.agentId),
        eq(emailMessages.threadId, message.threadId),
        ne(emailMessages.id, message.id),
        or(isNotNull(emailMessages.sessionId), isNotNull(emailMessages.runId)),
        sql`person_email_key(${emailMessages.sender}) = person_email_key(${message.sender})`,
        sql`(${emailMessages.receivedAt}, ${emailMessages.id}) > (
          select received_at, id from email_messages where id = ${message.id})`,
        within,
      ),
    )
    .orderBy(desc(emailMessages.receivedAt), desc(emailMessages.id))
    .limit(1);
  return newer?.id;
}

/** Why a stored answer may no longer go out: the person has written again since. */
export async function outdatedReply(
  tx: Tx,
  intent: Pick<typeof actionIntents.$inferSelect, 'idempotencyKey'>,
  message: Message,
) {
  if (!intent.idempotencyKey.startsWith('email.send:')) return;
  const newer = await newerMessage(tx, message);
  if (newer) return `A newer message in this thread, ${newer}, needs the answer instead.`;
}

/** A new message withdraws answers to earlier ones that still wait for an administrator. */
export async function withdrawOutdatedReplies(tx: Tx, agentName: string, message: Message) {
  const pending = await tx
    .select({ intent: actionIntents, message: emailMessages })
    .from(actionIntents)
    .innerJoin(
      emailMessages,
      sql`${emailMessages.id}::text = ${actionIntents.payload}->>'emailMessageId'`,
    )
    .where(
      and(
        eq(actionIntents.agentId, message.agentId),
        eq(actionIntents.actionType, EMAIL_SEND_ACTION),
        eq(actionIntents.reviewStatus, 'pending'),
        answersMessage,
        eq(emailMessages.threadId, message.threadId),
      ),
    );
  const checked = await inOrder(pending, async ({ intent, message: answered }) =>
    (await outdatedReply(tx, intent, answered)) ? [intent] : [],
  );
  const outdated = checked.flat();
  if (!outdated.length) return;
  const { recordApprovalReviews } = await import('@/lib/runtime/approval-work');
  await recordApprovalReviews(tx, outdated, {
    actor: EMAIL_ACTOR,
    agentName,
    status: 'rejected',
    reason: 'The person wrote again before this answer was approved.',
    now: new Date(),
  });
}

/**
 * Bind an answer to the message it replies to. Only the newest message from a person can be
 * answered, and only once: writing again needs `again` and always waits for an administrator.
 */
export async function proposeReply(
  tx: Tx,
  message: Message,
  input: { text: string; again?: boolean },
  /** A test, and in an evaluation the messages that existed when its case was recorded. */
  { simulated, within }: { simulated: boolean; within?: SQL },
): Promise<OutboundProposal | { error: string }> {
  const recipient = extractEmailAddress(message.sender);
  if (!recipient) return { error: 'The sender’s address cannot receive a reply.' };
  const newer = await newerMessage(tx, message, within);
  if (newer) return { error: `This person has written again since. Answer message ${newer}.` };
  // A test shows what the agent would send, whatever was sent before.
  const earlier = simulated
    ? []
    : await tx
        .select({
          decision: actionIntents.decision,
          reviewStatus: actionIntents.reviewStatus,
          delivery: outboundActions.status,
        })
        .from(actionIntents)
        .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
        .where(
          and(
            eq(actionIntents.agentId, message.agentId),
            eq(actionIntents.actionType, EMAIL_SEND_ACTION),
            answersMessage,
            sql`${actionIntents.payload}->>'emailMessageId' = ${message.id}`,
          ),
        );
  // Policy refused it, so nobody decided on it and nothing was sent. The gateway tries it again.
  const attempts = earlier.filter(
    ({ decision, reviewStatus, delivery }) => decision !== 'deny' || reviewStatus || delivery,
  );
  if (
    attempts.some(
      ({ reviewStatus, delivery }) =>
        reviewStatus === 'pending' || delivery === 'queued' || delivery === 'sending',
    )
  )
    return { error: 'An answer to this message is already on its way or waiting for approval.' };
  if (attempts.length && !input.again)
    return {
      error:
        'You already answered this message, or the answer was refused. Set again to propose another one, which waits for approval.',
    };
  return {
    candidate: {
      type: EMAIL_SEND_ACTION,
      idempotencyKey: `email.send:${message.id}${attempts.length ? `:${attempts.length}` : ''}`,
      requiresReview: attempts.length > 0 || (await followsIntroductionWork(tx, message)),
      recipients: [recipient],
      payload: {
        draft: input.text,
        reason: attempts.length ? 'Another email in this thread' : 'Reply to an email',
        emailMessageId: message.id,
        threadId: message.threadId,
      },
    },
    respondsTo: message.ingestedAt ?? message.receivedAt,
  };
}
