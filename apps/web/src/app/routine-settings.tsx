import { saveRoutine } from '@/actions/routines';
import { updateXPublicMaterial } from '@/actions/x-reply';
import { XSearchFields } from '@/app/discovery-fields';
import { MoreOptions } from '@/app/more-options';
import { CheckField, HoursZone, NumberField, PresetField, TimeRange } from '@/app/routine-fields';
import type { RoutineState } from '@/app/routine-summary';
import { EditRow } from '@/components/edit-row';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { FormValues } from '@/lib/form-values';
import { rhythmText, waitText, weeklyText } from '@/lib/routine-plan';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { type AgentConfig, type AgentLimits, defaultLimits } from '@/lib/runtime/config';
import {
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import type { TimeWindow } from '@/lib/runtime/time-zone';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';
import { followingRoutine, followingSettings } from '@/lib/runtime/x/following/settings';
import { richFormats } from '@/lib/runtime/x/publication-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type XConnection = Awaited<ReturnType<typeof getXReplyConnection>>['connection'];
export interface RoutineSettingsInput {
  agentId: string;
  routine: ReturnType<typeof channelRoutines>[number];
  state: RoutineState;
  config: AgentConfig;
  connection: XConnection;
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

function hoursText(window: TimeWindow | undefined, timeZone: string | undefined, none: string) {
  if (!window) return none;
  return `${window.start} to ${window.end} (${(timeZone ?? 'UTC').replaceAll('_', ' ')})`;
}

/** Nothing leaves then, whichever routine wrote it. */
function QuietHoursRow({
  agentId,
  config,
  values,
}: Pick<RoutineSettingsInput, 'agentId' | 'config' | 'values'>) {
  const quiet = config.limits?.quietHours;
  return (
    <EditRow
      label="Quiet hours"
      value={hoursText(quiet, config.timeZone, 'None')}
      unset={!quiet}
      description="Nothing it writes is sent during these hours, on any channel. It goes out when they end."
      values={values}
      owns={['quietStart', 'quietEnd', 'timeZone']}
      action={saveRoutine}
    >
      <TimeRange
        name="quiet"
        legend="Quiet hours"
        hint="Leave both empty to send at any time."
        {...{ start: '', end: '', ...quiet }}
      />
      <HoursZone agentId={agentId} value={config.timeZone} />
    </EditRow>
  );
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
  // What the account cannot do now stays chosen for when it can again.
  const hidden = richFormats.filter(
    (format) =>
      formats.has(format) &&
      (!publishes ||
        (format === 'image' && !connection.mediaScope) ||
        (format === 'long' && !premium)),
  );
  return (
    <>
      {hidden.map((format) => (
        <input key={format} type="hidden" name="formats" value={format} />
      ))}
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

function PostRhythmRow({
  policy,
  limits,
  values,
}: {
  policy?: EditorialPolicy;
  limits: AgentLimits;
  values: RoutineSettingsInput['values'];
}) {
  const field = new Map(values);
  return (
    <EditRow
      label="How often"
      value={rhythmText(limits, policy)}
      unset={!(policy && weeklyText(policy)) && !limits.maxPostsPerDay}
      description="It aims for the number a week. The other two are limits it cannot pass."
      values={values}
      owns={['weeklyMinimum', 'weeklyMaximum', 'maxPostsPerDay', 'postSpacingHours']}
      action={saveRoutine}
    >
      <div className="field-pair">
        <NumberField
          name="weeklyMinimum"
          label="At least per week"
          value={field.get('weeklyMinimum') ?? ''}
          min={0}
          max={168}
          required={false}
          placeholder="Its own choice"
        />
        <NumberField
          name="weeklyMaximum"
          label="At most per week"
          value={field.get('weeklyMaximum') ?? ''}
          min={1}
          max={168}
          required={false}
          placeholder="Its own choice"
        />
      </div>
      <div className="field-pair">
        <NumberField
          name="maxPostsPerDay"
          label="Never more per day than"
          value={field.get('maxPostsPerDay') ?? ''}
          min={1}
          max={24}
          required={false}
          placeholder="No limit"
        />
        <NumberField
          name="postSpacingHours"
          label="Hours apart, at least"
          value={field.get('postSpacingHours') ?? ''}
          min={0}
          max={168}
          required={false}
          placeholder="No limit"
        />
      </div>
    </EditRow>
  );
}

function PublishingRows({ state, config, connection, values }: RoutineSettingsInput) {
  const { settings } = state;
  const policy = settings.editorialPolicy;
  const limits = config.limits ?? defaultLimits;
  const topics = [
    policy?.topics && plainTextSnippet(policy.topics, 90),
    policy?.formats?.length && policy.formats.map((format) => formatNames[format]).join(', '),
    policy?.providerTrends && 'Follows trends',
  ].filter(Boolean);
  const guidance = settings.publishingInstructions;
  return (
    <>
      <EditRow
        label="What to post about"
        value={guidance ? plainTextSnippet(guidance, 160) : 'Follows the brief'}
        unset={!guidance}
        description="What it should write, and in what style. Leave it empty to follow the brief."
        values={values}
        owns={['publishingInstructions']}
        action={saveRoutine}
        size="wide"
      >
        <LongText
          name="publishingInstructions"
          label="What to post about"
          value={guidance ?? ''}
          placeholder="Share one practical lesson per post. Plain words, no hashtags."
        />
      </EditRow>
      <PostRhythmRow policy={policy} limits={limits} values={values} />
      <EditRow
        label="Topics and formats"
        value={topics.length ? topics.join(' · ') : 'Its own choice, short posts'}
        unset={!topics.length}
        values={values}
        owns={['topics', 'formatMix', 'formats', 'providerTrends']}
        action={saveRoutine}
      >
        <TopicFields policy={policy} connection={connection} />
      </EditRow>
    </>
  );
}

function RarePublishingRows({ agentId, state, config, connection, values }: RoutineSettingsInput) {
  const policy = state.settings.editorialPolicy;
  const facts = connection?.postPublicMaterial;
  return (
    <>
      <EditRow
        label="Best time to post"
        value={hoursText(policy?.preferred, config.timeZone, 'Any time of day')}
        unset={!policy?.preferred}
        values={values}
        owns={['preferredStart', 'preferredEnd', 'timeZone']}
        action={saveRoutine}
      >
        <TimeRange
          name="preferred"
          legend="Best time to post"
          hint="It aims for these hours."
          {...{ start: '', end: '', ...policy?.preferred }}
        />
        <HoursZone agentId={agentId} value={config.timeZone} />
      </EditRow>
      {connection && (
        <EditRow
          label="Facts it may share"
          value={facts ? plainTextSnippet(facts, 160) : 'None added'}
          unset={!facts}
          description="Posts may quote anything written here, so leave out what is not public."
          values={[
            ['agentId', agentId],
            ['connectionId', connection.connectionId],
          ]}
          owns={['postPublicMaterial']}
          action={updateXPublicMaterial}
          size="wide"
        >
          <LongText
            name="postPublicMaterial"
            label="Facts it may share"
            value={facts ?? ''}
            maxLength={4000}
            placeholder="Launch dates, public numbers, product names…"
          />
        </EditRow>
      )}
    </>
  );
}

function SearchRow({ config, values }: RoutineSettingsInput) {
  const queries = configuredXQueries(config);
  return (
    <EditRow
      label="What it searches for"
      value={list(
        queries.map(({ query }) => plainTextSnippet(query, 60)),
        'Its own choice',
      )}
      unset={!queries.length}
      description="It starts from these, and may search for other things too."
      values={values}
      owns={['xSearchQuerySettings']}
      action={saveRoutine}
      size="wide"
    >
      <XSearchFields prefix="agent" initialQueries={queries} />
    </EditRow>
  );
}

function DelayRow({ config, values }: RoutineSettingsInput) {
  const delay = (config.limits ?? defaultLimits).responseDelaySeconds;
  return (
    <EditRow
      label="How fast it answers"
      value={waitText(delay)}
      description="A short wait lets people finish. It applies to every channel the agent answers on."
      values={values}
      owns={['responseDelaySeconds']}
      action={saveRoutine}
    >
      <PresetField
        name="responseDelaySeconds"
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
    </EditRow>
  );
}

function LooksRow({ state: { settings }, connection, values }: RoutineSettingsInput) {
  const looks = [
    settings.inspectPublicMedia && 'Images and links',
    settings.monitorEngagement && 'Quotes and reposts',
  ].filter((text): text is string => Boolean(text));
  return (
    <EditRow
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
    </EditRow>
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
        <EditRow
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
          size="wide"
        >
          {state.choice === 'off' ? (
            // Switching it on decides this. Until then there is no permission to change.
            field.has(permission) && <input type="hidden" name={permission} value="on" />
          ) : (
            <>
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
            </>
          )}
          <LongText name={key} label={label} value={following[key]} placeholder={placeholder} />
        </EditRow>
      ))}
      <EditRow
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
      </EditRow>
    </>
  );
}

function FollowingListRows({ state, values }: RoutineSettingsInput) {
  const following = state.settings.following ?? followingSettings.parse({});
  return (
    <>
      {(
        [
          ['consider', 'Accounts to look at first'],
          ['pins', 'Accounts to always keep'],
        ] as const
      ).map(([key, label]) => (
        <EditRow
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
        </EditRow>
      ))}
    </>
  );
}

/** What an administrator changes about a routine now and then, one line each. */
export function RoutineSettings(input: RoutineSettingsInput) {
  const { id, trigger } = input.routine;
  return (
    <div className="group-surface">
      {id === X_PUBLISH_ROUTINE && <PublishingRows {...input} />}
      {id === X_DISCOVERY_ROUTINE && <SearchRow {...input} />}
      {id === followingRoutine && <FollowingRows {...input} />}
      {trigger === 'inbound' && <DelayRow {...input} />}
    </div>
  );
}

/** What is rarely changed after the first day. */
export function RareRoutineSettings(input: RoutineSettingsInput) {
  const { id } = input.routine;
  return (
    <MoreOptions>
      <div className="group-surface">
        {id === X_PUBLISH_ROUTINE && <RarePublishingRows {...input} />}
        {id === X_REPLY_ROUTINE && <LooksRow {...input} />}
        {id === followingRoutine ? (
          <FollowingListRows {...input} />
        ) : (
          <QuietHoursRow agentId={input.agentId} config={input.config} values={input.values} />
        )}
      </div>
    </MoreOptions>
  );
}
