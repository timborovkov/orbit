import type { RoutineState } from '@/app/routine-summary';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { discoverySettings, type StoredAgentConfig } from '@/lib/runtime/config';
import { defaultResponseDelaySeconds } from '@/lib/runtime/routines/settings';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type XConnection = Awaited<ReturnType<typeof getXReplyConnection>>['connection'];
export type FormValues = [name: string, value: string][];

/** The hours between posts as they apply now, including the account's older setting. */
export function postingInterval(state: RoutineState, connection: XConnection) {
  return state.settings.intervalHours === undefined
    ? connection?.postIntervalHours
    : state.settings.intervalHours;
}

/**
 * Every saved setting of a routine as the form fields `saveRoutine` reads. One control can then
 * replace its own fields and send the rest back unchanged.
 */
export function routineValues({
  agentId,
  version,
  routine,
  state,
  config,
  connection,
  enabledTools,
}: {
  agentId: string;
  version: number;
  routine: ReturnType<typeof channelRoutines>[number];
  state: RoutineState;
  config: StoredAgentConfig;
  connection: XConnection;
  enabledTools: ReadonlySet<string>;
}): FormValues {
  const { settings } = state;
  const policy = settings.editorialPolicy;
  const interval = postingInterval(state, connection);
  const discovery = discoverySettings(config);
  const following = settings.following ?? followingSettings.parse({});
  // Before the first choice both are on, so switching the activity on is enough. Once it is on,
  // having neither was a decision.
  const either = enabledTools.has('x.follow') || enabledTools.has('x.unfollow');
  const first = !either && state.choice === 'off';
  const flag = (name: string, on?: boolean): FormValues => (on ? [[name, 'on']] : []);
  return [
    ['agentId', agentId],
    ['version', String(version)],
    ['routineId', routine.id],
    ['choice', state.choice],
    ['mode', state.mode],
    ['delaySeconds', String(settings.delaySeconds ?? defaultResponseDelaySeconds)],
    ['intervalMinutes', String(settings.intervalMinutes ?? routine.intervalMinutesDefault ?? '')],
    ['intervalHours', String(interval ?? '')],
    ['publishingInstructions', settings.publishingInstructions ?? ''],
    ...flag('inspectPublicMedia', settings.inspectPublicMedia),
    ...flag('monitorEngagement', settings.monitorEngagement),
    ...flag('editorialEnabled', Boolean(policy)),
    ...(policy?.formats ?? []).map((format): [string, string] => ['formats', format]),
    ...flag('providerTrends', policy?.providerTrends),
    ['timezone', policy?.timezone ?? 'UTC'],
    ['topics', policy?.topics ?? ''],
    ['formatMix', policy?.formatMix ?? ''],
    ['weeklyMinimum', String(policy?.weeklyMinimum ?? 3)],
    ['weeklyMaximum', String(policy?.weeklyMaximum ?? 5)],
    // A plan that starts next to a fixed interval must not hold that interval back.
    ['spacingHours', String(policy?.spacingHours ?? (interval ? 0 : 6))],
    ['dailyLimit', String(policy?.dailyLimit ?? (interval ? 24 : 2))],
    ['preferredStart', policy?.preferred?.start ?? ''],
    ['preferredEnd', policy?.preferred?.end ?? ''],
    ['quietStart', policy?.quiet?.start ?? ''],
    ['quietEnd', policy?.quiet?.end ?? ''],
    ...flag('suggestFollows', first || enabledTools.has('x.follow')),
    ...flag('suggestUnfollows', first || enabledTools.has('x.unfollow')),
    ['strategy', following.strategy],
    ['cleanup', following.cleanup],
    ['consider', following.consider.join('\n')],
    ['pins', following.pins.join('\n')],
    ['target', String(following.target)],
    ['cap', String(following.cap)],
    ['xSearchQuerySettings', JSON.stringify(configuredXQueries(config))],
    ['xDiscoveryFilters', JSON.stringify(discovery.filters)],
    ['xDiscoveryMaxPostsPerPoll', String(discovery.maxPosts)],
  ];
}

/** The saved values with some fields replaced by what a form now holds. */
export function withChanges(values: FormValues, owned: readonly string[], changes?: FormData) {
  const form = new FormData();
  const replaced = new Set(owned);
  for (const [name, value] of values) if (!replaced.has(name)) form.append(name, value);
  changes?.forEach((value, name) => form.append(name, value));
  return form;
}
