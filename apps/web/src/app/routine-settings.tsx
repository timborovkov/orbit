import type { ReactNode } from 'react';

import { saveRoutine } from '@/actions/routines';
import { updateXPublicMaterial } from '@/actions/x-reply';
import { XSearchFields } from '@/app/discovery-fields';
import { DiscoveryFilterFields } from '@/app/discovery-filter-fields';
import {
  CheckField,
  PostingHoursFields,
  PostingRhythmFields,
  PresetField,
  SearchPaceFields,
} from '@/app/routine-fields';
import { RoutineSetting } from '@/app/routine-setting';
import type { RoutineState } from '@/app/routine-summary';
import { type FormValues, postingInterval } from '@/app/routine-values';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { everyMinutes, postingRhythm, rhythmText, waitText } from '@/lib/routine-plan';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { discoverySettings, type StoredAgentConfig } from '@/lib/runtime/config';
import {
  defaultResponseDelaySeconds,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';
import { followingRoutine, followingSettings } from '@/lib/runtime/x/following/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type XConnection = Awaited<ReturnType<typeof getXReplyConnection>>['connection'];
export interface RoutineSettingsInput {
  agentId: string;
  routine: ReturnType<typeof channelRoutines>[number];
  state: RoutineState;
  config: StoredAgentConfig;
  connection: XConnection;
  enabledTools: ReadonlySet<string>;
  values: FormValues;
}

function LongText({
  name,
  label,
  value,
  placeholder,
  help,
  maxLength = 12000,
}: {
  name: string;
  label: string;
  value: string;
  placeholder?: string;
  help?: string;
  maxLength?: number;
}) {
  const id = `routine-${name}`;
  return (
    <Field>
      <FieldLabel htmlFor={id} className="sr-only">
        {label}
      </FieldLabel>
      <Textarea
        id={id}
        className="writing-area writing-area-tall"
        name={name}
        defaultValue={value}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-describedby={help ? `${id}-help` : undefined}
      />
      {help && <FieldDescription id={`${id}-help`}>{help}</FieldDescription>}
    </Field>
  );
}

function list(items: string[], none: string) {
  if (!items.length) return none;
  return items.length > 3
    ? `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`
    : items.join(', ');
}

function hoursText(policy?: EditorialPolicy) {
  const parts = [
    policy?.preferred && `Best ${policy.preferred.start} to ${policy.preferred.end}`,
    policy?.quiet && `never ${policy.quiet.start} to ${policy.quiet.end}`,
  ].filter(Boolean);
  if (!policy || !parts.length) return 'Any time of day';
  const text = parts.join(', ');
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)} (${policy.timezone.replaceAll('_', ' ')})`;
}

const formatNames = {
  thread: 'Thread',
  repost: 'Repost',
  image: 'Image',
  long: 'Long post',
  quote: 'Quote',
} as const;

function TopicFields({
  policy,
  connection,
}: {
  policy?: EditorialPolicy;
  connection: XConnection;
}) {
  const formats = new Set(policy?.formats);
  const publishes = connection?.publishScope && !connection.revokedAt;
  const premium = ['Premium', 'PremiumPlus'].includes(connection?.subscriptionType ?? '');
  const trends = connection?.trendSnapshot;
  return (
    <>
      <input type="hidden" name="editorialEnabled" value="on" />
      <Field>
        <FieldLabel htmlFor="routine-topics">Topics</FieldLabel>
        <Textarea
          id="routine-topics"
          className="writing-area"
          name="topics"
          maxLength={2000}
          defaultValue={policy?.topics}
          placeholder="Shipping faster, release notes, lessons from customers"
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="routine-mix">Mix of formats</FieldLabel>
        <Input
          id="routine-mix"
          name="formatMix"
          maxLength={1000}
          defaultValue={policy?.formatMix}
          placeholder="Mostly short posts, one thread a week"
        />
      </Field>
      {publishes && (
        <fieldset className="check-list">
          <legend>Besides short posts, it may write</legend>
          <CheckField name="formats" value="thread" checked={formats.has('thread')}>
            Threads
          </CheckField>
          <CheckField name="formats" value="repost" checked={formats.has('repost')}>
            Reposts of other accounts
          </CheckField>
          {connection.mediaScope && (
            <CheckField name="formats" value="image" checked={formats.has('image')}>
              Images with a description
            </CheckField>
          )}
          {premium && (
            <CheckField name="formats" value="long" checked={formats.has('long')}>
              Long posts
            </CheckField>
          )}
          <CheckField name="formats" value="quote" checked={formats.has('quote')}>
            Quote posts (I verified that X gives this account Enterprise quote access)
          </CheckField>
          {!premium && <p className="muted">Long posts need X Premium on the account.</p>}
        </fieldset>
      )}
      <CheckField name="providerTrends" checked={policy?.providerTrends}>
        Look at what is trending for this account
      </CheckField>
      {trends && (trends.availability ?? trends.signals.length > 0) && (
        <section className="trend-signals" aria-label="Recent trend signals">
          <h3>Trending for it now</h3>
          {trends.availability && <p className="muted">{trends.availability}</p>}
          <ul role="list">
            {trends.signals.map((signal) => (
              <li key={signal.source + signal.topic}>
                <strong>{signal.topic}</strong> <span className="muted">{signal.evidence}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Both belong to regular posting, so they appear once it has a rhythm. */
function PostingPlanRows({
  policy,
  connection,
  values,
}: Pick<RoutineSettingsInput, 'connection' | 'values'> & { policy?: EditorialPolicy }) {
  const topics = [
    policy?.topics && plainTextSnippet(policy.topics, 90),
    policy?.formats?.length && policy.formats.map((format) => formatNames[format]).join(', '),
    policy?.providerTrends && 'Follows trends',
  ].filter(Boolean);
  return (
    <>
      <RoutineSetting
        label="Time of day"
        value={hoursText(policy)}
        unset={!policy?.preferred && !policy?.quiet}
        values={values}
        owns={[
          'editorialEnabled',
          'timezone',
          'preferredStart',
          'preferredEnd',
          'quietStart',
          'quietEnd',
        ]}
        action={saveRoutine}
      >
        <PostingHoursFields
          timezone={policy?.timezone}
          preferred={{ start: '', end: '', ...policy?.preferred }}
          quiet={{ start: '', end: '', ...policy?.quiet }}
        />
      </RoutineSetting>
      <RoutineSetting
        label="Topics and formats"
        value={topics.length ? topics.join(' · ') : 'Its own choice, short posts'}
        unset={!topics.length}
        values={values}
        owns={['editorialEnabled', 'topics', 'formatMix', 'formats', 'providerTrends']}
        action={saveRoutine}
      >
        <TopicFields policy={policy} connection={connection} />
      </RoutineSetting>
    </>
  );
}

function PublishingRows({
  agentId,
  routine,
  state,
  connection,
  values,
}: RoutineSettingsInput): ReactNode {
  const { settings } = state;
  const policy = settings.editorialPolicy;
  const interval = postingInterval(state, connection);
  const rhythm = postingRhythm(interval, policy);
  const minimumHours = routine.publication?.minimumIntervalHours ?? 1;
  const field = new Map(values);
  const guidance = settings.publishingInstructions;
  const facts = connection?.postPublicMaterial;
  return (
    <>
      <RoutineSetting
        label="What to post about"
        value={guidance ? plainTextSnippet(guidance, 160) : 'Follows the brief'}
        unset={!guidance}
        hint="What it should write, and in what style. Leave it empty to follow the brief."
        values={values}
        owns={['publishingInstructions']}
        action={saveRoutine}
        wide
      >
        <LongText
          name="publishingInstructions"
          label="What to post about"
          value={guidance ?? ''}
          placeholder="Share one practical lesson per post. Plain words, no hashtags."
        />
      </RoutineSetting>
      <RoutineSetting
        label="How often"
        value={rhythmText(interval, policy)}
        values={values}
        owns={[
          'rhythm',
          'intervalHours',
          'editorialEnabled',
          'weeklyMinimum',
          'weeklyMaximum',
          'dailyLimit',
          'spacingHours',
        ]}
        action={saveRoutine}
      >
        <PostingRhythmFields
          initial={rhythm}
          hours={interval ?? 24}
          minimumHours={minimumHours}
          hasPlan={Boolean(policy)}
          weeklyMinimum={field.get('weeklyMinimum') ?? '3'}
          weeklyMaximum={field.get('weeklyMaximum') ?? '5'}
          dailyLimit={field.get('dailyLimit') ?? '2'}
          spacingHours={field.get('spacingHours') ?? '6'}
        />
      </RoutineSetting>
      {rhythm !== 'none' && (
        <PostingPlanRows policy={policy} connection={connection} values={values} />
      )}
      {connection && (
        <RoutineSetting
          label="Facts it may share"
          value={facts ? plainTextSnippet(facts, 160) : 'None added'}
          unset={!facts}
          hint="Posts may quote anything written here, so leave out what is not public."
          values={[
            ['agentId', agentId],
            ['connectionId', connection.connectionId],
          ]}
          owns={['postPublicMaterial']}
          action={updateXPublicMaterial}
          wide
        >
          <LongText
            name="postPublicMaterial"
            label="Facts it may share"
            value={facts ?? ''}
            maxLength={4000}
            placeholder="Launch dates, public numbers, product names…"
          />
        </RoutineSetting>
      )}
    </>
  );
}

function SearchRows({ agentId, routine, state, config, values }: RoutineSettingsInput) {
  const queries = configuredXQueries(config);
  const { maxPosts, filters } = discoverySettings(config);
  const minutes = state.settings.intervalMinutes ?? routine.intervalMinutesDefault ?? 5;
  const skips = [
    `Older than ${filters.maxPostAgeHours} hours`,
    filters.skipRecentlyEngagedAuthors && 'people it just talked to',
    filters.rules.length > 0 &&
      `${filters.rules.length} ${filters.rules.length === 1 ? 'rule' : 'rules'}`,
  ].filter(Boolean);
  return (
    <>
      <RoutineSetting
        label="What it searches for"
        value={list(
          queries.map(({ query }) => plainTextSnippet(query, 60)),
          'Nothing yet',
        )}
        unset={!queries.length}
        hint="Each search looks through new posts on X. Try one to see what it finds."
        values={values}
        owns={['xSearchQuerySettings']}
        action={saveRoutine}
        wide
      >
        <XSearchFields
          agentId={agentId}
          prefix="agent"
          initialQueries={queries}
          initialMaxPosts={maxPosts}
          initialFilters={filters}
          searchesOnly
        />
      </RoutineSetting>
      <RoutineSetting
        label="Posts it skips"
        value={skips.join(', ')}
        hint="These are left out before the agent reads them, which also saves money."
        values={values}
        owns={['xDiscoveryFilters']}
        action={saveRoutine}
        wide
      >
        <DiscoveryFilterFields prefix="agent" initial={filters} open />
      </RoutineSetting>
      <RoutineSetting
        label="How often"
        value={`${everyMinutes(minutes)}, up to ${maxPosts} posts`}
        values={values}
        owns={['intervalMinutes', 'xDiscoveryMaxPostsPerPoll']}
        action={saveRoutine}
      >
        <SearchPaceFields
          minutes={minutes}
          initialMaxPosts={maxPosts}
          queryCount={queries.length}
        />
      </RoutineSetting>
    </>
  );
}

function ReplyRows({ routine, state, connection, values }: RoutineSettingsInput) {
  const { settings } = state;
  const delay = settings.delaySeconds ?? defaultResponseDelaySeconds;
  const looks = [
    settings.inspectPublicMedia && 'Images and links',
    settings.monitorEngagement && 'Quotes and reposts',
  ].filter((text): text is string => Boolean(text));
  return (
    <>
      <RoutineSetting
        label="How fast it answers"
        value={waitText(delay)}
        hint="A short wait lets people finish. A newer message in the same conversation starts it again."
        values={values}
        owns={['delaySeconds']}
        action={saveRoutine}
      >
        <PresetField
          name="delaySeconds"
          label="Answer"
          unit="Seconds to wait"
          value={delay}
          min={0}
          max={86400}
          presets={[0, 60, 300, 900, 3600].map((seconds) => ({
            value: String(seconds),
            label: waitText(seconds),
          }))}
        />
      </RoutineSetting>
      {routine.id === X_REPLY_ROUTINE && (
        <RoutineSetting
          label="What else it looks at"
          value={list(looks, 'Only the text')}
          unset={!looks.length}
          values={values}
          owns={['inspectPublicMedia', 'monitorEngagement']}
          action={saveRoutine}
        >
          <div className="check-list">
            <CheckField name="inspectPublicMedia" checked={settings.inspectPublicMedia}>
              Look at images and links in posts before replying
            </CheckField>
            <CheckField name="monitorEngagement" checked={settings.monitorEngagement}>
              Notice when its recent posts are quoted or reposted
            </CheckField>
          </div>
          {settings.monitorEngagement && (
            <p className="muted">
              Quote lookup: {connection?.engagementAccess.quote_tweets ?? 'not checked yet'}. Repost
              lookup: {connection?.engagementAccess.retweeted_by ?? 'not checked yet'}.
            </p>
          )}
        </RoutineSetting>
      )}
    </>
  );
}

function FollowingRows({ state, values }: RoutineSettingsInput) {
  const following = state.settings.following ?? followingSettings.parse({});
  const field = new Set(values.filter(([, value]) => value === 'on').map(([name]) => name));
  return (
    <>
      {(
        [
          {
            key: 'strategy',
            permission: 'suggestFollows',
            label: 'Who to follow',
            allow: 'Suggest accounts to follow',
            placeholder: 'Founders and product people who write about shipping software.',
          },
          {
            key: 'cleanup',
            permission: 'suggestUnfollows',
            label: 'Who to unfollow',
            allow: 'Suggest accounts to unfollow',
            placeholder: 'Accounts that went quiet or only post promotions.',
          },
        ] as const
      ).map(({ key, permission, label, allow, placeholder }) => (
        <RoutineSetting
          key={key}
          label={label}
          value={
            field.has(permission)
              ? plainTextSnippet(following[key], 160) || 'Its own judgement'
              : 'No suggestions'
          }
          unset={!field.has(permission) || !following[key]}
          values={values}
          owns={[key, permission]}
          action={saveRoutine}
          wide
        >
          <input
            type="hidden"
            name={`${permission}Was`}
            value={field.has(permission) ? 'on' : ''}
          />
          <div className="check-list">
            <CheckField name={permission} checked={field.has(permission)}>
              {allow}
            </CheckField>
          </div>
          <LongText name={key} label={label} value={following[key]} placeholder={placeholder} />
        </RoutineSetting>
      ))}
      {(
        [
          ['consider', 'Accounts to look at first'],
          ['pins', 'Accounts to always keep'],
        ] as const
      ).map(([key, label]) => (
        <RoutineSetting
          key={key}
          label={label}
          value={list(
            following[key].map((handle) => `@${handle}`),
            'None',
          )}
          unset={!following[key].length}
          values={values}
          owns={[key]}
          action={saveRoutine}
        >
          <LongText
            name={key}
            label={label}
            value={following[key].join('\n')}
            placeholder="@handle"
            help="One account on each line."
          />
        </RoutineSetting>
      ))}
      <RoutineSetting
        label="How many"
        value={`Trims back to ${following.target}, never more than ${following.cap}`}
        values={values}
        owns={['target', 'cap']}
        action={saveRoutine}
      >
        <div className="field-pair">
          {(
            [
              ['target', 'Trim the list back to'],
              ['cap', 'Never follow more than'],
            ] as const
          ).map(([key, label]) => (
            <Field key={key}>
              <FieldLabel htmlFor={`routine-${key}`}>{label}</FieldLabel>
              <Input
                type="number"
                id={`routine-${key}`}
                name={key}
                min={1}
                max={100000}
                required
                defaultValue={following[key]}
              />
            </Field>
          ))}
        </div>
      </RoutineSetting>
    </>
  );
}

/** What an administrator can change about a routine, one line each. */
export function RoutineSettings(input: RoutineSettingsInput) {
  const { id, trigger } = input.routine;
  return (
    <div className="setting-rows">
      {id === X_PUBLISH_ROUTINE && <PublishingRows {...input} />}
      {id === X_DISCOVERY_ROUTINE && <SearchRows {...input} />}
      {id === followingRoutine && <FollowingRows {...input} />}
      {trigger === 'inbound' && <ReplyRows {...input} />}
    </div>
  );
}
