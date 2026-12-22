import { expect, test } from 'bun:test';

import { routineState } from '@/app/routine-summary';
import { routineValues } from '@/app/routine-values';
import { withChanges } from '@/lib/form-values';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';

const routine = channelRoutines().find(({ id }) => id === X_PUBLISH_ROUTINE)!;

function values(setting: object, may: string[] = []) {
  const stored: object = {
    timeZone: 'Europe/Berlin',
    limits: {
      responseDelaySeconds: 60,
      quietHours: { start: '20:00', end: '07:00' },
      postSpacingHours: 12,
    },
    routines: { [X_PUBLISH_ROUTINE]: setting },
  };
  const config = stored as Parameters<typeof routineState>[1];
  const state = routineState(
    routine,
    config,
    { connection: null, manualXReplyReview: false },
    false,
    { own: new Set(may), workspace: new Set() },
    new Set(may),
  );
  return routineValues({
    agentId: 'agent',
    version: 4,
    routine,
    state,
    config,
    enabledTools: new Set(may),
  });
}
const plan = {
  formats: ['thread', 'image'],
  timezone: 'Europe/Berlin',
  topics: 'Release notes',
  formatMix: '',
  weeklyMinimum: 2,
  weeklyMaximum: 4,
  spacingHours: 12,
  dailyLimit: 1,
  quiet: { start: '20:00', end: '07:00' },
};

test('changing one setting sends every other one back as it was', () => {
  const changes = new FormData();
  changes.set('publishingInstructions', 'Be brief.');
  const form = withChanges(
    values({ editorialPolicy: plan }, [X_POST_ACTION]),
    ['publishingInstructions'],
    changes,
  );
  expect(form.getAll('publishingInstructions')).toEqual(['Be brief.']);
  expect(form.getAll('formats')).toEqual(['thread', 'image']);
  expect(Object.fromEntries(form)).toMatchObject({
    agentId: 'agent',
    version: '4',
    choice: 'ask',
    editorialEnabled: 'on',
    topics: 'Release notes',
    weeklyMinimum: '2',
    postSpacingHours: '12',
    timeZone: 'Europe/Berlin',
    quietStart: '20:00',
    preferredStart: '',
  });
});

test('a box that was unticked is not sent back from the saved values', () => {
  const form = withChanges(values({ editorialPolicy: plan }), ['formats'], new FormData());
  expect(form.has('formats')).toBe(false);
  expect(form.get('topics')).toBe('Release notes');
});
