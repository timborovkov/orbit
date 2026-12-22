import { z } from 'zod';

import { db } from '@/lib/db';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { evaluationMoment } from '@/lib/runtime/evaluation';
import { cadenceSchema, cadenceText, scheduleText } from '@/lib/runtime/schedules/cadence';
import {
  deleteSchedule,
  listSchedules,
  saveSchedule,
  type Schedule,
} from '@/lib/runtime/schedules/store';
import { sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';

const view = ({ id, owner, text, cadence, nextAt }: Schedule) => ({
  scheduleId: id,
  owner: owner === 'agent' ? 'you' : 'administrator',
  text,
  repeats: cadenceText(cadence),
  next: nextAt.toISOString(),
});

const at = z.iso
  .datetime({ offset: true })
  .describe('The first or only time, with its UTC offset, such as 2026-05-04T09:00:00+02:00.');
const repeat = cadenceSchema.describe(
  'How often it comes back, at most once an hour. Times of day are in your own time zone. Days of the week count from 1 for Monday to 7 for Sunday.',
);
const text = scheduleText.describe(
  'What to remind yourself of, with every id and detail you will need then.',
);

/** Reminders only ever wake the agent. What it does about one is its own decision. */
export const schedulesTools: ToolSource = ({ config, session }) => {
  const timeZone = agentTimeZone(config);
  const own = (agentId: string) =>
    ({ agentId, owner: 'agent', createdBy: 'agent', timeZone }) as const;
  const list = sessionTool({
    name: 'list_schedules',
    description:
      'List your reminders and those your administrator set. You can change only your own.',
    effect: 'internal',
    input: z.object({}),
    execute: async (_input, { session }) => ({
      result: {
        schedules: (
          await listSchedules(db(), session.agentId, await evaluationMoment(session))
        ).map(view),
      },
    }),
  });
  if (session.kind === 'child') return [list];
  return [
    list,
    sessionTool({
      name: 'create_schedule',
      description:
        'Set yourself a reminder for a time, or one that repeats. It arrives in your inbox and wakes you. Use it for anything you promised or want to look at later, such as following up when nobody has answered.',
      effect: 'internal',
      input: z
        .object({ text, at: at.optional(), repeat: repeat.optional() })
        .refine((input) => input.at ?? input.repeat, 'Give a time, a repetition, or both.'),
      execute: ({ text: note, at: time, repeat: cadence }, { update }) =>
        update(async (tx, session) => {
          if (session.simulated) return test;
          const saved = await saveSchedule(tx, own(session.agentId), {
            text: note,
            cadence: cadence ?? null,
            at: time ? new Date(time) : undefined,
          });
          return { result: 'error' in saved ? saved : view(saved) };
        }),
    }),
    sessionTool({
      name: 'update_schedule',
      description: 'Replace one of your own reminders: its text, time and repetition.',
      effect: 'internal',
      input: z
        .object({ scheduleId: z.uuid(), text, at: at.optional(), repeat: repeat.optional() })
        .refine((input) => input.at ?? input.repeat, 'Give a time, a repetition, or both.'),
      execute: ({ scheduleId, text: note, at: time, repeat: cadence }, { update }) =>
        update(async (tx, session) => {
          if (session.simulated) return test;
          const saved = await saveSchedule(
            tx,
            own(session.agentId),
            { text: note, cadence: cadence ?? null, at: time ? new Date(time) : undefined },
            scheduleId,
          );
          return { result: 'error' in saved ? saved : view(saved) };
        }),
    }),
    sessionTool({
      name: 'delete_schedule',
      description: 'Remove one of your own reminders.',
      effect: 'internal',
      input: z.object({ scheduleId: z.uuid() }),
      execute: ({ scheduleId }, { update }) =>
        update(async (tx, session) => {
          if (session.simulated) return test;
          const removed = await deleteSchedule(tx, session.agentId, 'agent', scheduleId);
          return { result: 'error' in removed ? removed : { deleted: true } };
        }),
    }),
  ];
};

const test = {
  result: { status: 'suppressed', reasons: ['This is a test. Your schedules did not change.'] },
};
