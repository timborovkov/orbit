import 'server-only';

import { z } from 'zod';

import {
  defineOperation,
  maybeUntrusted,
  OperationFailure,
  settle,
  timestamp,
  untrusted,
  untrustedText,
} from '@/lib/server/operations/registry';
import { getTestSession, messageTestSession, startTestSession } from '@/lib/server/sessions';
import { versionSummaries } from '@/lib/server/version-refs';

const agentId = z.uuid().describe('Agent ID from list_agents.');
const sessionId = z.uuid().describe('sessionId from start_test_session.');
const text = z.string().trim().min(1).max(16_000);
const from = z
  .enum(['administrator', 'external'])
  .default('external')
  .describe(
    'Who the agent is told this comes from: its administrator, or outside Orbit, such as a post or an email.',
  );

export const sessionOperations = [
  defineOperation({
    name: 'start_test_session',
    title: 'Start a test session',
    description:
      'Start an isolated session of an agent and give it a first event. The agent works on its own, step by step, with a plan, notes and tools, until it has nothing left to do. External writes are recorded and never sent. It uses model budget. Follow it with get_test_session. Defaults to the latest configuration version.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/test-sessions' },
    output: z.object({ sessionId: z.uuid(), version: z.number().int() }),
    input: z.object({
      agentId,
      input: text,
      from,
      version: z.number().int().positive().optional().describe('Configuration version to test.'),
    }),
    async handler(input, { actor }) {
      const versions = await versionSummaries(input.agentId);
      const chosen =
        input.version === undefined
          ? versions.at(0)
          : versions.find((row) => row.version === input.version);
      if (!chosen) throw new OperationFailure('Configuration version not found.', 'not_found');
      const started = settle(
        await startTestSession(actor, input.agentId, chosen.id, {
          text: input.input,
          from: input.from,
        }),
      );
      return { sessionId: started.sessionId, version: chosen.version };
    },
  }),
  defineOperation({
    name: 'message_test_session',
    title: 'Send an event to a test session',
    description:
      'Put another message or event in a test session’s inbox. It wakes the agent, or joins the work it is doing.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/test-sessions/{sessionId}/events' },
    output: z.object({ message: z.string() }),
    input: z.object({ agentId, sessionId, input: text, from }),
    async handler(input) {
      return settle(
        await messageTestSession(input.agentId, input.sessionId, {
          text: input.input,
          from: input.from,
        }),
      );
    },
  }),
  defineOperation({
    name: 'get_test_session',
    title: 'Read a test session',
    description:
      'What a test session, or a task it delegated, is doing: status, plan, notes and up to 50 log entries after `afterEntry`. Poll it while the status is awake.',
    scope: 'read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    http: { method: 'GET', path: '/agents/{agentId}/test-sessions/{sessionId}' },
    output: z.object({
      status: z.enum(['awake', 'sleeping', 'ended', 'failed']),
      wakeAt: timestamp.nullable(),
      wakeReason: maybeUntrusted,
      lastError: z.string().nullable(),
      plan: untrustedText,
      notes: untrustedText,
      report: maybeUntrusted,
      spendMicros: z.number(),
      delegatedTasks: z.array(
        z.object({ sessionId: z.uuid(), status: z.string(), task: untrustedText }),
      ),
      entries: z.array(
        z.object({
          entry: z.number().int(),
          kind: z.enum(['events', 'assistant', 'tools']),
          at: timestamp,
          content: untrustedText,
        }),
      ),
    }),
    input: z.object({
      agentId,
      sessionId,
      afterEntry: z.coerce.number().int().min(0).default(0).describe('Last entry already read.'),
    }),
    async handler(input) {
      const found = await getTestSession(input.agentId, input.sessionId, input.afterEntry);
      if (!found) throw new OperationFailure('Session not found.', 'not_found');
      const { session, entries, tasks } = found;
      return {
        status: session.status,
        wakeAt: session.wakeAt,
        wakeReason: untrusted(session.wakeReason),
        lastError: session.lastError,
        plan: untrusted(session.plan),
        notes: untrusted(session.notes),
        report: untrusted(session.report),
        spendMicros: session.spendMicros,
        delegatedTasks: tasks.map((task) => ({
          sessionId: task.id,
          status: task.status,
          task: untrusted(task.objective),
        })),
        entries: entries.map((entry) => ({
          entry: entry.seq,
          kind: entry.kind,
          at: entry.createdAt,
          content: untrusted(
            typeof entry.message.content === 'string'
              ? entry.message.content
              : JSON.stringify(entry.message.content),
          ),
        })),
      };
    },
  }),
];
