import { expect, test } from 'bun:test';

import { routineState } from '@/app/routine-summary';
import { routineValues, withChanges } from '@/app/routine-values';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';

const routine = channelRoutines().find(({ id }) => id === X_PUBLISH_ROUTINE)!;

function values(setting: object) {
  const stored: object = { routines: { [X_PUBLISH_ROUTINE]: setting } };
  const config = stored as Parameters<typeof routineState>[1];
  const state = routineState(
    routine,
    config,
    { connection: null, manualXReplyReview: false },
    false,
    new Set(),
    new Set(),
  );
  return routineValues({
    agentId: 'agent',
    version: 4,
    routine,
    state,
    config,
    connection: null,
    enabledTools: new Set(),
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
    values({ enabled: true, mode: 'approval', editorialPolicy: plan }),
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
    spacingHours: '12',
    quietStart: '20:00',
    preferredStart: '',
  });
});

test('a box that was unticked is not sent back from the saved values', () => {
  const form = withChanges(
    values({ enabled: true, editorialPolicy: plan }),
    ['formats'],
    new FormData(),
  );
  expect(form.has('formats')).toBe(false);
  expect(form.get('topics')).toBe('Release notes');
});

test('switching off keeps how it asked before', () => {
  const form = withChanges(values({ enabled: true, mode: 'automatic' }), ['choice']);
  form.set('choice', 'off');
  expect(form.get('mode')).toBe('automatic');
});
