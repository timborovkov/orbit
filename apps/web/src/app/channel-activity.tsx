import type { ReactNode } from 'react';

import Link from 'next/link';

import { ChevronDown } from 'lucide-react';

import { saveRoutine } from '@/actions/routines';
import { ActivityChoice, type ActivityOption } from '@/app/activity-choice';
import { EditorialFields } from '@/app/editorial-fields';
import type { RoutineState } from '@/app/routine-summary';
import { WorkspaceForm } from '@/app/workspace-form';
import { FollowingFields } from '@/app/x-following';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  defaultResponseDelaySeconds,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type Routine = ReturnType<typeof channelRoutines>[number];
type XConnection = Awaited<ReturnType<typeof getXReplyConnection>>['connection'];

/** One thing the agent does on a channel: what it is, whether it runs, and its settings. */
export function ChannelActivity({
  id,
  state,
  open,
  children,
}: {
  id: string;
  state: RoutineState;
  open?: boolean;
  children: ReactNode;
}) {
  const { title, description, summary, problem, choice } = state;
  const heading = `routine-${id}-heading`;
  return (
    <section className="routine-card" aria-labelledby={heading}>
      <details open={open}>
        <summary className="routine-heading">
          <span className="activity-copy">
            <h4 id={heading}>{title}</h4>
            <span className="muted">{description}</span>
          </span>
          <span
            className="state-label"
            data-tone={problem ? 'attention' : choice === 'off' ? 'quiet' : 'ok'}
          >
            {problem ?? summary}
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <div className="activity-body">{children}</div>
      </details>
    </section>
  );
}

const off = { value: 'off', label: 'Off', hint: 'It leaves this alone.' } as const;
const read = {
  value: 'read',
  label: 'Only read',
  hint: 'Keeps the messages in Inbox and never answers.',
} as const;

function activityOptions(routine: Routine): ActivityOption[] {
  if (routine.id === followingRoutine)
    return [off, { value: 'ask', label: 'Ask me first', hint: 'You approve every change.' }];
  const thing = routine.publication ? 'post' : 'reply';
  return [
    off,
    ...(routine.trigger === 'inbound' ? [read] : []),
    {
      value: 'ask',
      label: 'Ask me first',
      hint: `Drafts each ${thing}. You approve it before it goes out.`,
    },
    {
      value: 'auto',
      label: 'By itself',
      hint: `${routine.publication ? 'Publishes' : 'Replies'} without asking once the agent is live.`,
    },
  ];
}

export function RoutineForm({
  agentId,
  version,
  routine,
  state,
  connection,
  hint,
  permissions,
  search,
}: {
  agentId: string;
  version: number;
  routine: Routine;
  state: RoutineState;
  connection: XConnection;
  hint?: ReactNode;
  permissions?: ReadonlySet<string>;
  /** What to search for. Only the search activity has it. */
  search?: ReactNode;
}) {
  const { settings, mode, choice, title, held, problem } = state;
  const inbound = routine.trigger === 'inbound';
  const publishing = routine.publication;
  const prefix = `routine-${routine.id}`;
  const following = routine.id === followingRoutine;
  const cadence = routine.intervalMinutesDefault !== undefined && (
    <CadenceField
      prefix={prefix}
      label={search ? 'Search every (minutes)' : 'Check every (minutes)'}
      minutes={settings.intervalMinutes ?? routine.intervalMinutesDefault}
    />
  );
  return (
    <WorkspaceForm
      revision={version}
      preserveValues
      configurationDraft
      action={saveRoutine}
      label="Save changes"
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="routineId" value={routine.id} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="mode" value={mode} />
      {/* Switching the mailbox or a permission elsewhere changes the saved choice. */}
      <ActivityChoice
        key={choice}
        name={title}
        initialChoice={choice}
        options={activityOptions(routine)}
      >
        {held && (
          <p className="channel-note">
            It still asks first, because you chose that for every {publishing ? 'post' : 'reply'} in{' '}
            <Link href={`/agents/${agentId}?tab=access&access=approvals`}>
              Settings, Ask me first
            </Link>
            .
          </p>
        )}
        {problem?.startsWith('Not allowed') && (
          <p className="channel-note">Save this once to give the agent permission.</p>
        )}
        {hint}
        {search}
        {following && <FollowingFields settings={settings} permissions={permissions} />}
        {publishing && (
          <PublishingFields
            prefix={prefix}
            routine={routine}
            settings={settings}
            connection={connection}
          />
        )}
        {search ? (
          <details className="form-disclosure">
            <summary>How often to search</summary>
            <div className="form-disclosure-body">{cadence}</div>
          </details>
        ) : (
          cadence
        )}
        {inbound && (
          <ReplyTiming
            prefix={prefix}
            routine={routine}
            settings={settings}
            connection={connection}
          />
        )}
      </ActivityChoice>
    </WorkspaceForm>
  );
}

function CheckOption({
  id,
  name,
  checked,
  label,
}: {
  id: string;
  name: string;
  checked?: boolean;
  label: string;
}) {
  return (
    <Field orientation="horizontal">
      <input
        type="checkbox"
        id={id}
        name={name}
        defaultChecked={checked}
        aria-labelledby={`${id}-label`}
      />
      <FieldLabel id={`${id}-label`} htmlFor={id}>
        {label}
      </FieldLabel>
    </Field>
  );
}

function CadenceField({
  prefix,
  label,
  minutes,
}: {
  prefix: string;
  label: string;
  minutes: number;
}) {
  return (
    <Field>
      <FieldLabel htmlFor={`${prefix}-cadence`}>{label}</FieldLabel>
      <Input
        id={`${prefix}-cadence`}
        name="intervalMinutes"
        type="number"
        min={1}
        max={1440}
        required
        defaultValue={minutes}
      />
    </Field>
  );
}

function ReplyTiming({
  prefix,
  routine,
  settings,
  connection,
}: {
  prefix: string;
  routine: Routine;
  settings: RoutineState['settings'];
  connection: XConnection;
}) {
  return (
    <details className="form-disclosure">
      <summary>More options</summary>
      <div className="form-disclosure-body">
        <Field>
          <FieldLabel htmlFor={`${prefix}-delay`}>Wait before replying (seconds)</FieldLabel>
          <Input
            id={`${prefix}-delay`}
            name="delaySeconds"
            type="number"
            min={0}
            max={86400}
            required
            defaultValue={settings.delaySeconds ?? defaultResponseDelaySeconds}
          />
        </Field>
        {routine.id === X_REPLY_ROUTINE && (
          <ReplyOptions prefix={prefix} settings={settings} connection={connection} />
        )}
      </div>
    </details>
  );
}

function PublishingFields({
  prefix,
  routine,
  settings,
  connection,
}: {
  prefix: string;
  routine: Routine;
  settings: RoutineState['settings'];
  connection: XConnection;
}) {
  const onX = routine.id === X_PUBLISH_ROUTINE;
  const interval =
    onX && settings.intervalHours === undefined
      ? connection?.postIntervalHours
      : settings.intervalHours;
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${prefix}-guidance`}>What to post about, and how</FieldLabel>
        <Textarea
          id={`${prefix}-guidance`}
          className="writing-area"
          name="publishingInstructions"
          aria-describedby={`${prefix}-guidance-help`}
          maxLength={12000}
          placeholder="Share one practical lesson per post. Plain words, no hashtags."
          defaultValue={settings.publishingInstructions ?? ''}
        />
        <FieldDescription id={`${prefix}-guidance-help`}>
          Leave this empty to follow the instructions in the brief.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${prefix}-interval`}>Post every (hours)</FieldLabel>
        <Input
          id={`${prefix}-interval`}
          name="intervalHours"
          aria-describedby={`${prefix}-interval-help`}
          type="number"
          min={routine.publication?.minimumIntervalHours}
          max={168}
          defaultValue={interval ?? ''}
        />
        <FieldDescription id={`${prefix}-interval-help`}>
          {routine.scheduleOpportunity
            ? 'Leave this empty to follow the posting plan, or to post only when something comes up.'
            : 'Leave this empty to stop recurring posts.'}
        </FieldDescription>
      </Field>
      {onX && (
        <details className="form-disclosure" open={Boolean(settings.editorialPolicy)}>
          <summary>Posting plan: topics, formats and quiet hours</summary>
          <div className="form-disclosure-body">
            <EditorialFields
              prefix={prefix}
              connection={connection}
              policy={settings.editorialPolicy}
            />
          </div>
        </details>
      )}
    </>
  );
}

function ReplyOptions({
  prefix,
  settings,
  connection,
}: {
  prefix: string;
  settings: RoutineState['settings'];
  connection: XConnection;
}) {
  return (
    <>
      <CheckOption
        id={`${prefix}-inspect`}
        name="inspectPublicMedia"
        checked={settings.inspectPublicMedia}
        label="Look at images and links in posts before replying"
      />
      <CheckOption
        id={`${prefix}-engagement`}
        name="monitorEngagement"
        checked={settings.monitorEngagement}
        label="Notice when its recent posts are quoted or reposted"
      />
      {settings.monitorEngagement && (
        <p className="muted">
          Quote lookup · {connection?.engagementAccess.quote_tweets ?? 'Unverified'} · Repost lookup
          · {connection?.engagementAccess.retweeted_by ?? 'Unverified'}
        </p>
      )}
    </>
  );
}
