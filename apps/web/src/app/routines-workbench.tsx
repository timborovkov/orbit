import Link from 'next/link';

import { saveRoutine } from '@/actions/routines';
import { WorkspaceForm } from '@/app/workspace-form';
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
    <section className="access-workbench" aria-label="Routines">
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
        const prefix = `routine-${routine.id}`;
        return (
          <section
            key={routine.id}
            className="access-workbench"
            aria-labelledby={`${prefix}-heading`}
          >
            <div className="editor-section-heading">
              <h2 id={`${prefix}-heading`}>{routine.label}</h2>
            </div>
            <WorkspaceForm
              key={version}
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
                    name="monitorEngagement"
                    id={prefix + '-engagement'}
                    defaultChecked={settings.monitorEngagement}
                  />
                  <FieldLabel htmlFor={prefix + '-engagement'}>
                    Monitor quotes and reposts of recent publications
                  </FieldLabel>
                </Field>
              )}
              {routine.id === X_REPLY_ROUTINE && connection?.ownRepliesPollResult && (
                <p role="status">{connection.ownRepliesPollResult}</p>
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
                  <Link href={`/agents/${agentId}?tab=configure`}>Edit discovery queries</Link>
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
                    <FieldLabel htmlFor={`${prefix}-interval`}>Posting interval (hours)</FieldLabel>
                    <Input
                      id={`${prefix}-interval`}
                      name="intervalHours"
                      type="number"
                      min={minimumIntervalHours}
                      max={168}
                      defaultValue={
                        (routine.id === X_PUBLISH_ROUTINE && settings.intervalHours === undefined
                          ? connection?.postIntervalHours
                          : settings.intervalHours) ?? ''
                      }
                    />
                    <FieldDescription>
                      {routine.scheduleOpportunity
                        ? 'Leave blank to use one-off opportunities.'
                        : 'Leave blank to turn off recurring posts.'}
                    </FieldDescription>
                  </Field>
                  {routine.id === X_PUBLISH_ROUTINE && (
                    <fieldset>
                      <legend>Publishing policy</legend>
                      {connection?.publishScope && !connection.revokedAt && (
                        <fieldset>
                          <legend>Allowed post formats</legend>
                          {(
                            [
                              'thread',
                              'repost',
                              ...(connection.mediaScope ? ['image' as const] : []),
                            ] as const
                          ).map((format) => (
                            <label key={format}>
                              <input
                                name="formats"
                                value={format}
                                type="checkbox"
                                defaultChecked={settings.editorialPolicy?.formats?.includes(format)}
                              />{' '}
                              {format === 'thread'
                                ? 'Thread'
                                : format === 'image'
                                  ? 'Image with alt text'
                                  : 'Native repost'}
                            </label>
                          ))}
                          {['Premium', 'PremiumPlus'].includes(
                            connection.subscriptionType ?? '',
                          ) ? (
                            <label>
                              <input
                                name="formats"
                                type="checkbox"
                                value="long"
                                defaultChecked={settings.editorialPolicy?.formats?.includes('long')}
                              />{' '}
                              Native long-form post
                            </label>
                          ) : (
                            <p className="muted">
                              Native long-form publishing requires verified X Premium access.
                            </p>
                          )}
                          <label>
                            <input
                              name="formats"
                              value="quote"
                              type="checkbox"
                              defaultChecked={settings.editorialPolicy?.formats?.includes('quote')}
                            />{' '}
                            I verified Enterprise quote-post entitlement for this account and enable
                            quote posts
                          </label>
                        </fieldset>
                      )}
                      <label>
                        <input
                          name="providerTrends"
                          type="checkbox"
                          defaultChecked={settings.editorialPolicy?.providerTrends}
                        />{' '}
                        Check X personalized trend availability when planning a post
                      </label>
                      <label>
                        <input
                          type="checkbox"
                          name="editorialEnabled"
                          defaultChecked={Boolean(settings.editorialPolicy)}
                        />{' '}
                        Apply publishing policy
                      </label>
                      {(
                        [
                          ['timezone', 'Timezone', 'UTC'],
                          ['topics', 'Topics', ''],
                          ['formatMix', 'Preferred format mix', ''],
                          ['weeklyMinimum', 'Preferred weekly minimum', 3],
                          ['weeklyMaximum', 'Preferred weekly maximum', 5],
                          ['spacingHours', 'Minimum spacing (hours)', 6],
                          ['dailyLimit', 'Daily publication limit', 2],
                        ] as const
                      ).map(([key, label, fallback]) => (
                        <Field key={key}>
                          <FieldLabel htmlFor={prefix + key}>{label}</FieldLabel>
                          <Input
                            name={key}
                            id={prefix + key}
                            type={typeof fallback === 'number' ? 'number' : 'text'}
                            defaultValue={settings.editorialPolicy?.[key] ?? fallback}
                          />
                        </Field>
                      ))}
                      {(['preferred', 'quiet'] as const).map((period) => (
                        <fieldset key={period}>
                          <legend>
                            {period === 'quiet' ? 'Quiet hours' : 'Preferred posting window'}
                          </legend>
                          {(['start', 'end'] as const).map((edge) => {
                            const name = period + (edge === 'start' ? 'Start' : 'End');
                            return (
                              <Field key={edge}>
                                <FieldLabel htmlFor={prefix + name}>
                                  {edge === 'start' ? 'From' : 'Until'}
                                </FieldLabel>
                                <Input
                                  type="time"
                                  id={prefix + name}
                                  name={name}
                                  defaultValue={settings.editorialPolicy?.[period]?.[edge]}
                                />
                              </Field>
                            );
                          })}
                        </fieldset>
                      ))}
                    </fieldset>
                  )}
                  <Field>
                    <FieldLabel htmlFor={`${prefix}-guidance`}>Publishing instructions</FieldLabel>
                    <Textarea
                      id={`${prefix}-guidance`}
                      name="publishingInstructions"
                      maxLength={12000}
                      defaultValue={settings.publishingInstructions ?? ''}
                    />
                    <FieldDescription>
                      Leave blank to use the agent’s operating instructions.
                    </FieldDescription>
                  </Field>
                </>
              )}
            </WorkspaceForm>
          </section>
        );
      })}
    </section>
  );
}
