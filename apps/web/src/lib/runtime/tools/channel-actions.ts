import { tool, type ToolSet } from 'ai';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { authorizeAction, type CandidateAction, type PolicyContext } from '@/lib/policy/gateway';
import { proposalTypes } from '@/lib/policy/scopes';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { browserReplyExists } from '@/lib/runtime/browser/submit';
import { extractEmailAddress } from '@/lib/runtime/email/headers';
import { emailIntroductionReviewFailure } from '@/lib/runtime/email/introduction';
import { startIntroductionWork } from '@/lib/runtime/introductions/flow';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import type { ToolCallRecord } from '@/lib/runtime/skills';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { discoveryRunBlockReason } from '@/lib/runtime/x/discovery-filters/staleness';
import { DM_ACTION, replyText } from '@/lib/runtime/x/dm/input';
import { manualXReplyMessage, routeManualXReply } from '@/lib/runtime/x/manual-reply-review';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { loadXReplyTarget, resolveXReplyKey } from '@/lib/runtime/x/reply';
import { X_REPLY_ACTION, xReplyDraft } from '@/lib/runtime/x/reply-input';
import { xPublicationSettings } from '@/lib/runtime/x/work';
import {
  actionIntents,
  emailMailboxes,
  emailMessages,
  introductionProposals,
  runs,
  xReplyCredentials,
} from '@/lib/schema';

const inputSchema = z.object({
  draft: z.string().trim().min(1).max(8000),
  reason: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe('For manual X review, explain why the conversation warrants a reply.'),
  target: z
    .uuid()
    .optional()
    .describe(
      'Owned source run for an X reply, or the incoming Orbit message ID for email or private X. Defaults to the current interaction.',
    ),
});
type Bound = { candidate: CandidateAction; onAuthorized?: (intentId: string) => Promise<void> };
async function bind(
  tx: Tx,
  policy: PolicyContext,
  type: string,
  input: z.infer<typeof inputSchema>,
  call: string,
): Promise<Bound | { error: string }> {
  const { agentId, runId } = policy;
  if (!runId) return { error: 'This tool needs a running task.' };
  const { draft, target } = input;
  const candidate: CandidateAction = {
    type,
    toolTargetRunId: runId,
    idempotencyKey: runId + ':' + type + ':' + call,
    payload: { draft },
  };
  if (type === X_POST_ACTION) {
    const [connection] = await tx
      .select()
      .from(xReplyCredentials)
      .where(eq(xReplyCredentials.agentId, agentId));
    if (!connection || connection.revokedAt || !parsePublication(draft, true))
      return {
        error:
          'An original post needs a connected X account and up to 280 characters without mentions.',
      };
    const settings = await xPublicationSettings(tx, connection);
    const richDraft = Boolean(settings.editorialPolicy?.formats?.length);
    const plan = parsePublication(draft, richDraft);
    if (
      !plan ||
      (plan.format !== 'text' && !settings.editorialPolicy?.formats?.includes(plan.format))
    )
      return { error: 'This publication format is unavailable.' };
    if (!settings.enabled) return { error: 'The X publishing routine is disabled.' };
    return {
      candidate: {
        ...candidate,
        idempotencyKey: type + ':' + agentId + ':' + runId,
        requiresReview:
          settings.mode !== 'automatic' || (!settings.intervalHours && !settings.explicitlyEnabled),
        payload: {
          draft,
          richDraft,
          accountId: connection.userId,
          connectionId: connection.connectionId,
          publicMaterial: connection.postPublicMaterial,
        },
      },
    };
  }
  if (type === X_REPLY_ACTION) {
    const source = target ?? runId;
    const x = await loadXReplyTarget(tx, agentId, source);
    if (!x || !xReplyDraft.safeParse(draft).success)
      return { error: 'Choose an eligible source post and a valid X reply draft.' };
    if (x.restriction) return { error: x.restriction };
    const block = await discoveryRunBlockReason(tx, agentId, source);
    if (block) return { error: block };
    if (await browserReplyExists(tx, agentId, x.postId))
      return { error: 'This agent already replied to this post from its browser.' };
    return {
      candidate: {
        ...candidate,
        toolTargetRunId: source,
        recipients: [x.recipient],
        idempotencyKey: await resolveXReplyKey(tx, agentId, x.userId, x.postId),
        payload: { draft, reason: input.reason, xUserId: x.userId, connectionId: x.connectionId },
      },
    };
  }
  if (type === 'email.send') {
    const [message] = await tx
      .select({
        id: emailMessages.id,
        sender: emailMessages.sender,
        threadId: emailMessages.threadId,
      })
      .from(emailMessages)
      .innerJoin(
        emailMailboxes,
        and(eq(emailMailboxes.agentId, emailMessages.agentId), eq(emailMailboxes.enabled, true)),
      )
      .where(
        and(
          eq(emailMessages.agentId, agentId),
          target ? eq(emailMessages.id, target) : eq(emailMessages.runId, runId),
        ),
      );
    const recipient = message && extractEmailAddress(message.sender);
    if (!message || !recipient)
      return { error: 'Choose a received message in this agent’s enabled mailbox.' };
    return {
      candidate: {
        ...candidate,
        idempotencyKey: 'email.send:' + message.id,
        recipients: [recipient],
        payload: { draft, emailMessageId: message.id, threadId: message.threadId },
      },
    };
  }
  if (type === DM_ACTION) {
    const [message] = await tx.execute<{
      id: string;
      peer_id: string;
      event_id: string;
      conversation_id: string;
      account_id: string;
      connection_id: string;
      thread_id: string;
      automatic: boolean;
    }>(sql`
      select m.*,t.peer_id,t.conversation_id,(c.dm_reply_mode='automatic' and c.dm_automatic_since<=m.occurred_at and not m.review_required) is true as automatic
      from x_dm_messages m join x_dm_threads t on t.id=m.thread_id join x_reply_credentials c on c.agent_id=m.agent_id and c.connection_id=m.connection_id and c.user_id=m.account_id
      where m.agent_id=${agentId} and m.id=${target ?? runId} and m.status in ('Queued for evaluation','Evaluating') and m.intent_id is null
      and m.sender_id=t.peer_id and t.opted_out_event_id is null and c.revoked_at is null and c.dm_enabled_at is not null and c.dm_replies_since<=m.occurred_at
      and c.dm_reply_mode<>'disabled' and c.ai_reply_approved_at is not null and c.oauth_scopes @> array['dm.read','dm.write']::text[] for update of m`);
    if (!message)
      return { error: 'Choose a pending, opted-in incoming DM on this agent’s connected account.' };
    return {
      candidate: {
        ...candidate,
        idempotencyKey: DM_ACTION + ':' + message.id,
        recipients: ['x:' + message.peer_id],
        requiresReview: !message.automatic,
        payload: {
          accountId: message.account_id,
          connectionId: message.connection_id,
          conversationId: message.conversation_id,
          messageId: message.id,
          eventId: message.event_id,
          threadId: message.thread_id,
        },
      },
      onAuthorized: async (intentId) => {
        await tx.execute(
          sql`update x_dm_messages set draft=${replyText(draft)},intent_id=${intentId},status='Draft' where id=${message.id} and agent_id=${agentId}`,
        );
      },
    };
  }
  const [source] = await tx
    .select({ recipients: runs.recipients })
    .from(runs)
    .where(and(eq(runs.agentId, agentId), eq(runs.id, runId)));
  return { candidate: { ...candidate, recipients: source?.recipients ?? [] } };
}
export async function channelActionTools(options: {
  policy: PolicyContext;
  gate: ToolStepGate;
  executionToken: string;
  calls: ToolCallRecord[];
}): Promise<ToolSet> {
  const { policy, gate, executionToken, calls } = options;
  const [mailbox] = await db()
    .select({ enabled: emailMailboxes.enabled })
    .from(emailMailboxes)
    .where(eq(emailMailboxes.agentId, policy.agentId));
  const grantable = new Set<string>([X_POST_ACTION, X_REPLY_ACTION, DM_ACTION, ...proposalTypes]);
  const operations = policy.enabledTools.filter((id) => grantable.has(id));
  if (mailbox?.enabled) operations.push('email.send');
  const tools: ToolSet = Object.fromEntries(
    operations.map((type) => [
      type.replaceAll('.', '_'),
      tool({
        description:
          'Propose ' +
          type +
          ' with a draft and its eligible target. Orbit derives recipients from the source and applies approval, consent and delivery settings. Only use facts appropriate for the destination.',
        inputSchema,
        async execute(input, { toolCallId }) {
          if (!gate.tryConsume()) return { error: 'Maximum tool steps reached.' };
          return db().transaction(async (tx) => {
            if (!(await lockApprovalAgent(tx, policy.agentId)))
              return { error: 'Agent unavailable.' };
            if (
              type === X_REPLY_ACTION &&
              policy.runId &&
              policy.runOrigin &&
              !['replay', 'playground', 'admin_chat'].includes(policy.runOrigin)
            ) {
              const manual = await routeManualXReply(tx, {
                agentId: policy.agentId,
                runId: policy.runId,
                targetRunId: input.target ?? policy.runId,
                executionToken,
                originKey: 'tool:' + policy.runId + ':' + toolCallId,
                draft: xReplyDraft.safeParse(input.draft).data ?? null,
                rationale: input.reason,
                manualAtStart: policy.manualXReplyReview === true,
              });
              if (manual) {
                const result =
                  'id' in manual
                    ? {
                        status: 'manual-review',
                        replyReviewId: manual.id,
                        reason: manualXReplyMessage,
                      }
                    : manual;
                calls.push({ tool: type, args: {}, result, policy: 'suppressed' });
                return result;
              }
            }
            const bound = await bind(tx, policy, type, input, toolCallId);
            if ('error' in bound) {
              calls.push({
                tool: type,
                args: {},
                result: null,
                policy: 'deny',
                error: bound.error,
              });
              return bound;
            }
            const decision = await authorizeAction(
              policy,
              { ...bound.candidate, executionToken },
              tx,
            );
            if (decision.created && ['allow', 'needs-approval'].includes(decision.decision))
              await bound.onAuthorized?.(decision.intentId);
            if (decision.decision === 'allow') {
              const [intent] = await tx
                .select()
                .from(actionIntents)
                .where(eq(actionIntents.id, decision.intentId));
              if (intent) await enqueueOutbound(tx, intent, policy.actor);
            }
            calls.push({
              tool: type,
              args: {},
              result: { intentId: decision.intentId },
              policy: decision.decision,
            });
            return {
              status: decision.decision,
              intentId: decision.intentId,
              reason: decision.reasons.join(' '),
            };
          });
        },
      }),
    ]),
  );
  if (policy.enabledTools.includes('email.introduction')) {
    tools.email_introduction = tool({
      description:
        'Request delivery of an existing agreed email introduction. Use its Orbit proposal ID. Both people must have agreed to the exact disclosure and an administrator must review it.',
      inputSchema: z.object({ proposalId: z.uuid() }),
      async execute({ proposalId }) {
        if (!gate.tryConsume()) return { error: 'Maximum tool steps reached.' };
        return db().transaction(async (tx) => {
          const transition = await startIntroductionWork(tx, policy, executionToken);
          if (transition) return { error: transition };
          const [intent] = await tx
            .select({ intent: actionIntents })
            .from(introductionProposals)
            .innerJoin(actionIntents, eq(actionIntents.id, introductionProposals.reviewIntentId))
            .where(
              and(
                eq(introductionProposals.id, proposalId),
                eq(introductionProposals.agentId, policy.agentId),
                eq(actionIntents.agentId, policy.agentId),
                eq(actionIntents.actionType, 'email.introduction'),
              ),
            );
          if (!intent)
            return { error: 'This proposal has no agreed email disclosure ready for review.' };
          const failure = await emailIntroductionReviewFailure(tx, intent.intent);
          if (failure) return { error: failure };
          const decision = await authorizeAction(
            policy,
            {
              type: 'email.introduction',
              executionToken,
              toolTargetRunId: policy.runId ?? undefined,
              requiresReview: true,
              idempotencyKey: intent.intent.idempotencyKey,
              recipients: intent.intent.recipients,
              payload: intent.intent.payload,
            },
            tx,
          );
          calls.push({
            tool: 'email.introduction',
            args: {},
            policy: decision.decision,
            result: { intentId: decision.intentId },
          });
          return {
            status: decision.decision,
            intentId: decision.intentId,
            reason: decision.reasons.join(' '),
          };
        });
      },
    });
  }
  return tools;
}
