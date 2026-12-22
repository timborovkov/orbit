import 'server-only';

import { z } from 'zod';

import { cadenceSchema, cadenceText, scheduleText } from '@/lib/runtime/schedules/cadence';
import type { Schedule } from '@/lib/runtime/schedules/store';
import {
  getMission,
  getSchedules,
  messageMission,
  persistSchedule,
  removeSchedule,
} from '@/lib/server/mission';
import {
  defineOperation,
  maybeUntrusted,
  OperationFailure,
  settle,
  timestamp,
  untrusted,
  untrustedText,
} from '@/lib/server/operations/registry';

const agentId = z.uuid().describe('Agent ID from list_agents.');
const scheduleId = z.uuid().describe('scheduleId from list_schedules, owned by the administrator.');
const message = z.object({ message: z.string() });
const schedule = z.object({
  scheduleId: z.uuid(),
  owner: z.enum(['administrator', 'agent']),
  text: untrustedText,
  repeats: z.string(),
  nextAt: timestamp,
});
const when = {
  text: scheduleText.describe('What to remind the agent of. It decides what to do about it.'),
  at: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('The first or only time. Required without `repeat`.'),
  repeat: cadenceSchema
    .optional()
    .describe(
      'How often it comes back, at most hourly. Times of day are in the agent’s time zone; days of the week run from 1 for Monday to 7 for Sunday.',
    ),
};

const view = (row: Schedule) => ({
  scheduleId: row.id,
  owner: row.owner,
  text: untrusted(row.text),
  repeats: cadenceText(row.cadence),
  nextAt: row.nextAt,
});
const input = ({ text, at, repeat }: z.infer<z.ZodObject<typeof when>>) => ({
  text,
  cadence: repeat ?? null,
  at: at ? new Date(at) : undefined,
});

export const missionOperations = [
  defineOperation({
    name: 'get_agent_plan',
    title: 'See what an agent is doing',
    description:
      'The agent’s own plan and notes, whether it is working or asleep, and when and why it wakes next.',
    scope: 'read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    http: { method: 'GET', path: '/agents/{agentId}/plan' },
    output: z.object({
      status: z.enum(['awake', 'sleeping', 'ended', 'failed']),
      plan: untrustedText,
      notes: untrustedText,
      wakeAt: timestamp.nullable(),
      wakeReason: maybeUntrusted,
      lastError: z.string().nullable(),
    }),
    input: z.object({ agentId }),
    async handler(target) {
      const mission = await getMission(target.agentId);
      if (!mission) throw new OperationFailure('This agent has not started yet.', 'not_found');
      return {
        status: mission.status,
        plan: untrusted(mission.plan),
        notes: untrusted(mission.notes),
        wakeAt: mission.wakeAt,
        wakeReason: untrusted(mission.wakeReason),
        lastError: mission.lastError,
      };
    },
  }),
  defineOperation({
    name: 'message_agent',
    title: 'Send a message to an agent',
    description:
      'Write to the agent as its administrator. The message reaches the real, ongoing work and can lead to external actions within the agent’s permissions. A paused agent reads it after it resumes.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/messages' },
    output: message,
    input: z.object({ agentId, text: z.string().trim().min(1).max(16_000) }),
    async handler(target, { actor }) {
      return settle(await messageMission(actor, target.agentId, target.text));
    },
  }),
  defineOperation({
    name: 'list_schedules',
    title: 'List an agent’s schedules',
    description:
      'Reminders that wake the agent: those an administrator set and those it set itself.',
    scope: 'read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    http: { method: 'GET', path: '/agents/{agentId}/schedules' },
    output: z.object({ schedules: z.array(schedule) }),
    input: z.object({ agentId }),
    async handler(target) {
      return { schedules: (await getSchedules(target.agentId)).map(view) };
    },
  }),
  defineOperation({
    name: 'create_schedule',
    title: 'Add a schedule',
    description:
      'Remind the agent of something once or repeatedly. A reminder only wakes it; nothing else starts.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/schedules' },
    output: schedule,
    input: z.object({ agentId, ...when }),
    async handler(target, { actor }) {
      return view(settle(await persistSchedule(actor, target.agentId, input(target))).schedule);
    },
  }),
  defineOperation({
    name: 'update_schedule',
    title: 'Change a schedule',
    description: 'Replace the text, time and repetition of an administrator’s schedule.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'PUT', path: '/agents/{agentId}/schedules/{scheduleId}' },
    output: schedule,
    input: z.object({ agentId, scheduleId, ...when }),
    async handler(target, { actor }) {
      return view(
        settle(await persistSchedule(actor, target.agentId, input(target), target.scheduleId))
          .schedule,
      );
    },
  }),
  defineOperation({
    name: 'delete_schedule',
    title: 'Remove a schedule',
    description: 'Remove an administrator’s schedule. The agent’s own cannot be removed here.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/agents/{agentId}/schedules/{scheduleId}' },
    output: message,
    input: z.object({ agentId, scheduleId }),
    async handler(target, { actor }) {
      return settle(await removeSchedule(actor, target.agentId, target.scheduleId));
    },
  }),
];
