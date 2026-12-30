import { and, desc, eq, isNotNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { withdrawAction } from '@/lib/runtime/outbound/withdraw';
import { SessionLostError } from '@/lib/runtime/sessions/store';
import { type Session, sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';
import { actionIntents, agentSessions, jobs, outboundActions } from '@/lib/schema';

/** A test sees only what it proposed itself, and a real session sees no tests. */
const visibleTo = (session: Session) =>
  session.simulated
    ? eq(actionIntents.sessionId, session.id)
    : sql`NOT coalesce(${agentSessions.simulated}, false)`;

const listActions = sessionTool({
  name: 'list_my_actions',
  description:
    'List what you asked Orbit to send or do, newest first: waiting for approval, queued, sent, refused or failed, with the text. Use it before you act on something twice or to see what became of a proposal.',
  effect: 'internal',
  input: z.object({
    only: z
      .enum(['open', 'all'])
      .default('all')
      .describe('open for those waiting for approval or delivery.'),
  }),
  execute: async ({ only }, { session }) => {
    const rows = await db()
      .select({
        intent: actionIntents,
        delivery: outboundActions.status,
        reason: outboundActions.reason,
        sentAt: outboundActions.completedAt,
        dueAt: jobs.availableAt,
      })
      .from(actionIntents)
      .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
      .leftJoin(jobs, eq(jobs.id, outboundActions.jobId))
      .leftJoin(agentSessions, eq(agentSessions.id, actionIntents.sessionId))
      .where(
        and(
          eq(actionIntents.agentId, session.agentId),
          visibleTo(session),
          only === 'open'
            ? or(
                eq(actionIntents.reviewStatus, 'pending'),
                sql`${outboundActions.status} IN ('queued', 'sending')`,
              )
            : // Lookups are recorded as intents too, without any of these.
              or(
                isNotNull(actionIntents.callKey),
                isNotNull(actionIntents.reviewStatus),
                isNotNull(outboundActions.id),
              ),
        ),
      )
      .orderBy(desc(actionIntents.createdAt), desc(actionIntents.id))
      .limit(25);
    return {
      result: {
        actions: rows.map(({ intent, delivery, reason, sentAt, dueAt }) => {
          const waiting = intent.reviewStatus === 'pending';
          const { draft, url, targetId, emailMessageId, sourceEventId } = intent.payload;
          return {
            actionId: intent.id,
            type: intent.actionType,
            status: delivery ?? (waiting ? 'waiting for approval' : intent.decision),
            proposedAt: intent.createdAt.toISOString(),
            ...(delivery === 'queued' && dueAt && { deliveryFrom: dueAt.toISOString() }),
            ...(delivery === 'sent' && sentAt && { sentAt: sentAt.toISOString() }),
            ...((reason ?? intent.reasons.length) && {
              reason: reason ?? intent.reasons.join(' '),
            }),
            ...(intent.reviewNote && { note: intent.reviewNote }),
            target: { url, targetId, emailMessageId, sourceEventId },
            text: typeof draft === 'string' ? draft.slice(0, 500) : undefined,
          };
        }),
      },
    };
  },
});

const withdraw = sessionTool({
  name: 'withdraw_action',
  description:
    'Take back one of your actions while it waits for approval or delivery, for example because a newer message changed what you want to say. You can then propose something else for the same target.',
  effect: 'internal',
  input: z.object({ actionId: z.uuid() }),
  execute: async ({ actionId }, { session, token }) => ({
    // The agent's lock comes before the session's, unlike in `update`.
    result: await db().transaction(async (tx) => {
      await lockApprovalAgent(tx, session.agentId);
      const [held] = await tx
        .select({ token: agentSessions.executionToken })
        .from(agentSessions)
        .where(eq(agentSessions.id, session.id))
        .for('update');
      if (held?.token !== token) throw new SessionLostError();
      const [visible] = await tx
        .select({ id: actionIntents.id })
        .from(actionIntents)
        .leftJoin(agentSessions, eq(agentSessions.id, actionIntents.sessionId))
        .where(and(eq(actionIntents.id, actionId), visibleTo(session)));
      if (!visible) return { error: 'You have no action with this id.' };
      return await withdrawAction(tx, session.agentId, actionId);
    }),
  }),
});

export const actionsTools: ToolSource = ({ session }) =>
  session.kind === 'child' ? [listActions] : [listActions, withdraw];
