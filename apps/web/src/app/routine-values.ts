import type { RoutineState } from '@/app/routine-summary';
import type { FormValues } from '@/lib/form-values';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { type AgentConfig, defaultLimits } from '@/lib/runtime/config';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';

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
  config: AgentConfig;
  enabledTools: ReadonlySet<string>;
}): FormValues {
  const { settings } = state;
  const policy = settings.editorialPolicy;
  const limits = config.limits ?? defaultLimits;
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
    ['xDiscoveryPaused', String(config.xDiscoveryPaused)],
  ];
}
