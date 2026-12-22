import type { RoutineState } from '@/app/routine-summary';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { defaultLimits, discoverySettings, type StoredAgentConfig } from '@/lib/runtime/config';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';

export type FormValues = [name: string, value: string][];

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
  enabledTools,
}: {
  agentId: string;
  version: number;
  routine: ReturnType<typeof channelRoutines>[number];
  state: RoutineState;
  config: StoredAgentConfig;
  enabledTools: ReadonlySet<string>;
}): FormValues {
  const { settings } = state;
  const policy = settings.editorialPolicy;
  const limits = config.limits ?? defaultLimits;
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
    ['publishingInstructions', settings.publishingInstructions ?? ''],
    ...flag('inspectPublicMedia', settings.inspectPublicMedia),
    ...flag('monitorEngagement', settings.monitorEngagement),
    ...flag('editorialEnabled', Boolean(policy)),
    ...(policy?.formats ?? []).map((format): [string, string] => ['formats', format]),
    ...flag('providerTrends', policy?.providerTrends),
    ['topics', policy?.topics ?? ''],
    ['formatMix', policy?.formatMix ?? ''],
    ['weeklyMinimum', String(policy?.weeklyMinimum ?? 3)],
    ['weeklyMaximum', String(policy?.weeklyMaximum ?? 5)],
    ['preferredStart', policy?.preferred?.start ?? ''],
    ['preferredEnd', policy?.preferred?.end ?? ''],
    ['timeZone', config.timeZone ?? ''],
    ['responseDelaySeconds', String(limits.responseDelaySeconds)],
    ['quietStart', limits.quietHours?.start ?? ''],
    ['quietEnd', limits.quietHours?.end ?? ''],
    ['maxPostsPerDay', String(limits.maxPostsPerDay ?? '')],
    ['postSpacingHours', String(limits.postSpacingHours ?? '')],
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
    ['xDiscoveryPaused', String(discovery.paused)],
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
