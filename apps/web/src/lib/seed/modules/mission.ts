import type { JSONValue, ModelMessage } from 'ai';
import { and, eq, inArray } from 'drizzle-orm';

import { EMAIL_SEND_ACTION } from '@/lib/runtime/outbound/types';
import { type Cadence, nextOccurrence } from '@/lib/runtime/schedules/cadence';
import { FIXTURE_X_REPLY_POST } from '@/lib/runtime/x/fixture';
import { legacyXReplyKey, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import {
  actionIntents,
  agentSchedules,
  agentSessions,
  sessionEntries,
  sessionInbox,
  sessionToolCalls,
} from '@/lib/schema';
import { demoTime } from '@/lib/seed/clock';
import {
  DEMO_ACTOR,
  DEMO_AGENTS,
  DEMO_CONFIGS,
  DEMO_EMAIL,
  DEMO_INTENTS,
  DEMO_MISSIONS,
  DEMO_SCHEDULES,
} from '@/lib/seed/ids';
import { overwrite } from '@/lib/seed/overwrite';
import type { SeedContext, SeedModule } from '@/lib/seed/types';

const HOUR = 60 * 60 * 1000;
const weekly: Cadence = { every: 'week', days: [1], time: '09:00' };

const post = FIXTURE_X_REPLY_POST;
const xDraft =
  'Acme Worklog shows what changed and why across delivery work. I can walk you through an example.';
const xReason = 'Explain how Acme Worklog records delivery changes.';
const emailDraft = 'You can find your invoices under Billing in your workspace settings.';

type LogStep = { at: Date } & (
  | { event: Pick<typeof sessionInbox.$inferInsert, 'key' | 'source' | 'type' | 'body'> }
  | { text: string; call?: { tool: string; input: unknown; result: unknown } }
);

async function log(tx: SeedContext['tx'], sessionId: string, steps: LogStep[]) {
  const entries: (typeof sessionEntries.$inferInsert)[] = [];
  const events: (typeof sessionInbox.$inferInsert)[] = [];
  const calls: (typeof sessionToolCalls.$inferInsert)[] = [];
  const entry = (kind: 'events' | 'assistant' | 'tools', message: ModelMessage, createdAt: Date) =>
    entries.push({ sessionId, seq: entries.length + 1, kind, message, createdAt });
  for (const step of steps) {
    if ('event' in step) {
      const deliveredSeq = entry('events', { role: 'user', content: step.event.body }, step.at);
      events.push({ ...step.event, sessionId, createdAt: step.at, deliveredSeq });
      continue;
    }
    if (!step.call) {
      entry('assistant', { role: 'assistant', content: step.text }, step.at);
      continue;
    }
    const { tool, input, result } = step.call;
    const toolCallId = `demo-${entries.length + 1}`;
    const seq = entry(
      'assistant',
      {
        role: 'assistant',
        content: [
          { type: 'text', text: step.text },
          { type: 'tool-call', toolCallId, toolName: tool, input },
        ],
      },
      step.at,
    );
    calls.push({
      sessionId,
      seq,
      position: 0,
      callId: toolCallId,
      tool,
      input,
      status: 'done',
      output: { result },
    });
    const output = { type: 'json' as const, value: result as JSONValue };
    entry(
      'tools',
      { role: 'tool', content: [{ type: 'tool-result', toolCallId, toolName: tool, output }] },
      step.at,
    );
  }
  await tx.insert(sessionEntries).values(entries);
  if (events.length) await tx.insert(sessionInbox).values(events);
  if (calls.length) await tx.insert(sessionToolCalls).values(calls);
}

/** The ongoing work of John, who practises, and Sarah, who is live. Maya is paused and has none. */
export const missionModule: SeedModule = {
  name: 'mission',
  async apply({ tx, now }) {
    const hours = (count: number) => demoTime(now, count * HOUR);
    const owners = [DEMO_AGENTS.john, DEMO_AGENTS.sarah];
    // A worker may have continued them since the last seed.
    await tx.delete(agentSchedules).where(inArray(agentSchedules.agentId, owners));
    await tx
      .delete(agentSessions)
      .where(and(inArray(agentSessions.agentId, owners), eq(agentSessions.kind, 'mission')));

    await tx.insert(agentSessions).values([
      {
        id: DEMO_MISSIONS.john,
        agentId: DEMO_AGENTS.john,
        configurationId: DEMO_CONFIGS.johnV2,
        kind: 'mission',
        simulated: false,
        status: 'sleeping',
        objective:
          'Represent Acme Worklog, discover potential customers, and arrange demos with a human.',
        plan: '1. Look for founders who ask about time tracking (daily).\n2. Offer a demo only after they describe a real problem.\n3. Check whether the demo call was booked.',
        notes: 'Short answers that start with a question get more replies than links.',
        nextSeq: 8,
        wakeAt: hours(3),
        wakeReason: 'look for new conversations about time tracking',
        spendMicros: 42_000,
        actor: DEMO_ACTOR,
        createdAt: hours(-72),
        updatedAt: hours(-1),
      },
      {
        id: DEMO_MISSIONS.sarah,
        agentId: DEMO_AGENTS.sarah,
        configurationId: DEMO_CONFIGS.sarahV2,
        kind: 'mission',
        simulated: false,
        status: 'sleeping',
        objective: 'Answer product questions, troubleshoot safely, and escalate when needed.',
        plan: 'Answer new mail. Check the billing dispute again tomorrow.',
        nextSeq: 5,
        wakeAt: hours(20),
        wakeReason: 'check the billing dispute again',
        actor: DEMO_ACTOR,
        createdAt: hours(-72),
        updatedAt: hours(-2),
      },
    ]);
    await log(tx, DEMO_MISSIONS.john, [
      {
        at: hours(-2),
        event: {
          key: 'orbit-demo:focus',
          source: 'administrator',
          type: 'message',
          body: 'Focus on small teams this week.',
        },
      },
      {
        at: hours(-2),
        text: 'Small teams it is. I will put that in my plan.',
        call: {
          tool: 'update_plan',
          input: { plan: 'Look for founders of small teams.' },
          result: { saved: true },
        },
      },
      {
        at: hours(-1),
        event: {
          key: `x:${post.id}`,
          source: 'external',
          type: 'x mention',
          body: JSON.stringify({
            postId: post.id,
            author: { id: post.authorId, username: post.authorUsername },
            text: post.text,
          }),
        },
      },
      {
        at: hours(-1),
        text: 'This author asks for exactly what we do, so an answer helps.',
        call: {
          tool: 'x_reply',
          input: { postId: post.id, text: xDraft, reason: xReason },
          result: { status: 'waiting for approval' },
        },
      },
      { at: hours(-1), text: 'My reply waits for approval. I look again this afternoon.' },
    ]);
    await log(tx, DEMO_MISSIONS.sarah, [
      {
        at: hours(-2),
        event: {
          key: `email:${DEMO_EMAIL.messageId}`,
          source: 'external',
          type: 'email.received',
          body: `From: customer@example.test\nSubject: Invoice history\nmessageId: ${DEMO_EMAIL.messageId}\nthreadId: ${DEMO_EMAIL.threadId}\n\nWhere can I find my invoices?`,
        },
      },
      {
        at: hours(-2),
        text: 'I can answer this from the billing guide.',
        call: {
          tool: 'reply_to_email',
          input: { messageId: DEMO_EMAIL.messageId, text: emailDraft },
          result: { status: 'waiting for approval' },
        },
      },
      { at: hours(-2), text: 'The answer about invoices waits for approval.' },
    ]);
    await tx.insert(sessionInbox).values({
      sessionId: DEMO_MISSIONS.john,
      key: 'orbit-demo:pricing',
      source: 'administrator',
      type: 'message',
      body: 'The new pricing page is online. Read it before you mention prices.',
      createdAt: now,
    });

    const proposals = [
      {
        id: DEMO_INTENTS.johnXReply,
        agentId: DEMO_AGENTS.john,
        sessionId: DEMO_MISSIONS.john,
        callKey: `session:${DEMO_MISSIONS.john}:5:0`,
        actionType: X_REPLY_ACTION,
        recipients: [`x:${post.authorId}`],
        payload: { postId: post.id, draft: xDraft, reason: xReason },
        idempotencyKey: legacyXReplyKey(DEMO_AGENTS.john, post.id),
        createdAt: hours(-1),
      },
      {
        id: DEMO_EMAIL.intentId,
        agentId: DEMO_AGENTS.sarah,
        sessionId: DEMO_MISSIONS.sarah,
        callKey: `session:${DEMO_MISSIONS.sarah}:2:0`,
        actionType: EMAIL_SEND_ACTION,
        recipients: ['customer@example.test'],
        payload: {
          draft: emailDraft,
          emailMessageId: DEMO_EMAIL.messageId,
          threadId: DEMO_EMAIL.threadId,
        },
        idempotencyKey: `email.send:${DEMO_EMAIL.messageId}`,
        createdAt: hours(-2),
      },
    ];
    await tx
      .insert(actionIntents)
      .values(
        proposals.map((proposal) => ({
          ...proposal,
          reviewStatus: 'pending' as const,
          decision: 'needs-approval',
          reasons: ['An administrator must review this proposal.'],
        })),
      )
      // Its session is new, and what an administrator decided meanwhile stays.
      .onConflictDoUpdate({
        target: actionIntents.id,
        set: overwrite(actionIntents, ['sessionId']),
      });
    await tx.insert(agentSchedules).values([
      {
        id: DEMO_SCHEDULES.johnDemo,
        agentId: DEMO_AGENTS.john,
        owner: 'agent',
        text: 'Check whether the discovery call was booked.',
        nextAt: hours(48),
        createdBy: DEMO_ACTOR,
      },
      {
        id: DEMO_SCHEDULES.johnReview,
        agentId: DEMO_AGENTS.john,
        owner: 'administrator',
        text: 'Review last week’s conversations and write down what worked.',
        cadence: weekly,
        nextAt: nextOccurrence(weekly, now, 'UTC'),
        createdBy: DEMO_ACTOR,
      },
      {
        id: DEMO_SCHEDULES.sarahBilling,
        agentId: DEMO_AGENTS.sarah,
        owner: 'agent',
        text: 'Check the billing dispute again.',
        nextAt: hours(20),
        createdBy: DEMO_ACTOR,
      },
    ]);
  },
};
