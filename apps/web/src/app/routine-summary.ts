import { channelAction, type channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import {
  configuredRoutine,
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type Routine = ReturnType<typeof channelRoutines>[number];
type XConnection = Awaited<ReturnType<typeof getXReplyConnection>>['connection'];

/** The saved state of a routine, falling back to the channel settings it predates. */
export function routineState(
  routine: Routine,
  config: StoredAgentConfig,
  connection: XConnection,
  emailEnabled: boolean,
  approvals: ReadonlySet<string>,
) {
  const settings = configuredRoutine(config, routine.id);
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
  const minutes = routine.intervalMinutesDefault;
  const summary = !enabled
    ? 'Off'
    : routine.trigger === 'inbound' || routine.publication
      ? sendingLabel
      : minutes !== undefined
        ? `Every ${settings.intervalMinutes ?? minutes} min`
        : 'Enabled';
  return { settings, enabled, mode, summary };
}
