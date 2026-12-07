import Link from 'next/link';

import { ChevronDown } from 'lucide-react';

import { saveRoutine } from '@/actions/routines';
import { EditorialFields } from '@/app/editorial-fields';
import { WorkspaceForm } from '@/app/workspace-form';
import { FollowingFields } from '@/app/x-following';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { channelAction, channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import {
  configuredRoutine,
  defaultResponseDelaySeconds,
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

export function RoutinesWorkbench({
  agentId,
  version,
  config,
  xAccount,
  emailEnabled,
  approvalTools,
}: {
  agentId: string;
  version: number;
  config: StoredAgentConfig;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  emailEnabled: boolean;
  approvalTools: string[];
}) {
  const connection = xAccount.connection;
  const approvals = new Set(approvalTools);
  return (
    <section className="routine-list" aria-label="Routines">
      {channelRoutines().map((routine) => {
        const settings = configuredRoutine(config, routine.id);
        const inbound = routine.trigger === 'inbound';
        const publishing = routine.publication;
        const minimumIntervalHours = publishing?.minimumIntervalHours ?? 1;
        const minutes = routine.intervalMinutesDefault;
        const enabled =
          routine.id === X_DISCOVERY_ROUTINE
            ? !config.xDiscoveryPaused && configuredXQueries(config).length > 0
            : (settings.enabled ??
              (routine.id === EMAIL_REPLY_ROUTINE
                ? emailEnabled
                : routine.id === X_DM_ROUTINE
                  ? Boolean(connection?.dmEnabledAt)
                  : routine.id === X_REPLY_ROUTINE
                    ? Boolean(connection?.mentionsEnabled)
                    : routine.id === X_PUBLISH_ROUTINE && Boolean(connection?.postIntervalHours)));
        const mode =
          settings.mode ??
          (routine.id === X_DM_ROUTINE
            ? (connection?.dmReplyMode ?? 'disabled')
            : routine.id === X_PUBLISH_ROUTINE
              ? connection?.postAutomatic
                ? 'automatic'
                : 'approval'
              : routine.action &&
                  (channelAction(routine.action)?.action.alwaysRequiresApproval ||
                    approvals.has(routine.action))
                ? 'approval'
                : 'automatic');
        const sendingLabel =
          mode === 'approval'
            ? 'Approval required'
            : mode === 'automatic'
              ? 'Automatic in Live'
              : 'Sending disabled';
        const summary = !enabled
          ? 'Off'
          : inbound || publishing
            ? sendingLabel
            : minutes !== undefined
              ? `Every ${settings.intervalMinutes ?? minutes} min`
              : 'Enabled';
        const prefix = `routine-${routine.id}`;
        return (
          <section key={routine.id} className="routine-card" aria-labelledby={`${prefix}-heading`}>
            <details open={routine.id === EMAIL_REPLY_ROUTINE}>
              <summary className="routine-heading">
                <h2 id={`${prefix}-heading`}>{routine.label}</h2>
                <span className="routine-state">{summary}</span>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <WorkspaceForm
                revision={version}
                preserveValues
                action={saveRoutine}
                label={`Save ${routine.label} routine`}
              >
                <input type="hidden" name="agentId" value={agentId} />
                <input type="hidden" name="routineId" value={routine.id} />
                <input type="hidden" name="version" value={version} />
                <Field orientation="horizontal">
                  <input
                    key={enabled ? 'enabled' : 'disabled'}
                    id={`${prefix}-enabled`}
                    name="enabled"
                    type="checkbox"
                    defaultChecked={enabled}
                  />
                  <FieldLabel htmlFor={`${prefix}-enabled`}>Enable routine</FieldLabel>
                </Field>
                {routine.id === X_REPLY_ROUTINE && (
                  <Field orientation="horizontal">
                    <input
                      type="checkbox"
                      id={prefix + '-inspect'}
                      name="inspectPublicMedia"
                      defaultChecked={settings.inspectPublicMedia}
                    />
                    <FieldLabel htmlFor={prefix + '-inspect'}>
                      Inspect images and linked destinations in public X posts
                    </FieldLabel>
                  </Field>
                )}
                {routine.id === X_REPLY_ROUTINE && (
                  <Field orientation="horizontal">
                    <input
                      type="checkbox"
                      name="monitorEngagement"
                      id={prefix + '-engagement'}
                      defaultChecked={settings.monitorEngagement}
                    />
                    <FieldLabel htmlFor={prefix + '-engagement'}>
                      Monitor quotes and reposts of recent publications
                    </FieldLabel>
                  </Field>
                )}
                {routine.id === X_REPLY_ROUTINE && settings.monitorEngagement && (
                  <p className="muted">
                    Quote lookup · {connection?.engagementAccess.quote_tweets ?? 'Unverified'} ·
                    Repost lookup · {connection?.engagementAccess.retweeted_by ?? 'Unverified'}
                  </p>
                )}
                {routine.id === X_REPLY_ROUTINE && connection?.ownRepliesPollResult && (
                  <p role="status">{connection.ownRepliesPollResult}</p>
                )}
                {routine.id === 'x.following' && (
                  <>
                    <FollowingFields settings={settings} />
                    <p className="muted">
                      Manage follow and unfollow permissions in{' '}
                      <Link
                        className="person-source-link"
                        href={`/agents/${agentId}?tab=access&access=approvals`}
                      >
                        Approval rules
                      </Link>
                      . Each change requires approval.
                    </p>
                    {enabled && !connection?.followScopes && (
                      <Link
                        className="person-source-link"
                        href={'/agents/' + agentId + '?tab=access&access=approvals#x-account'}
                      >
                        Reconnect X to grant following permissions
                      </Link>
                    )}
                  </>
                )}
                {minutes !== undefined && (
                  <Field>
                    <FieldLabel htmlFor={`${prefix}-cadence`}>
                      {routine.id === X_DISCOVERY_ROUTINE ? 'Discovery' : 'Run'} interval (minutes)
                    </FieldLabel>
                    <Input
                      id={`${prefix}-cadence`}
                      name="intervalMinutes"
                      type="number"
                      min={1}
                      max={1440}
                      required
                      defaultValue={settings.intervalMinutes ?? minutes}
                    />
                  </Field>
                )}
                {routine.id === X_DISCOVERY_ROUTINE && (
                  <Button asChild variant="outline">
                    <Link href={`/agents/${agentId}?tab=configure&config=discovery`}>
                      Edit discovery queries
                    </Link>
                  </Button>
                )}
                {(inbound || publishing) && (
                  <Field>
                    <FieldLabel htmlFor={`${prefix}-mode`}>Sending mode</FieldLabel>
                    <select
                      id={`${prefix}-mode`}
                      name="mode"
                      defaultValue={mode}
                      className="native-select"
                    >
                      <option value="automatic">Automatic in Live</option>
                      <option value="approval">Require approval</option>
                      <option value="disabled">Disabled</option>
                    </select>
                  </Field>
                )}
                {inbound && (
                  <Field>
                    <FieldLabel htmlFor={`${prefix}-delay`}>
                      Minimum response delay (seconds)
                    </FieldLabel>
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
                )}
                {publishing && (
                  <>
                    <Field>
                      <FieldLabel htmlFor={`${prefix}-interval`}>
                        Posting interval (hours)
                      </FieldLabel>
                      <Input
                        id={`${prefix}-interval`}
                        name="intervalHours"
                        aria-describedby={`${prefix}-interval-help`}
                        type="number"
                        min={minimumIntervalHours}
                        max={168}
                        defaultValue={
                          (routine.id === X_PUBLISH_ROUTINE && settings.intervalHours === undefined
                            ? connection?.postIntervalHours
                            : settings.intervalHours) ?? ''
                        }
                      />
                      <FieldDescription id={`${prefix}-interval-help`}>
                        {routine.scheduleOpportunity
                          ? 'Leave blank for editorial-policy timing, or one-off opportunities without a policy.'
                          : 'Leave blank to turn off recurring posts.'}
                      </FieldDescription>
                    </Field>
                    {routine.id === X_PUBLISH_ROUTINE && (
                      <EditorialFields
                        prefix={prefix}
                        connection={connection}
                        policy={settings.editorialPolicy}
                      />
                    )}
                    <Field>
                      <FieldLabel htmlFor={`${prefix}-guidance`}>
                        Publishing instructions
                      </FieldLabel>
                      <Textarea
                        id={`${prefix}-guidance`}
                        name="publishingInstructions"
                        aria-describedby={`${prefix}-guidance-help`}
                        maxLength={12000}
                        defaultValue={settings.publishingInstructions ?? ''}
                      />
                      <FieldDescription id={`${prefix}-guidance-help`}>
                        Leave blank to use the agent’s operating instructions.
                      </FieldDescription>
                    </Field>
                  </>
                )}
              </WorkspaceForm>
            </details>
          </section>
        );
      })}
    </section>
  );
}
