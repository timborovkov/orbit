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
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

/** The one choice an administrator makes about an activity. */
export type ActivityMode = 'off' | 'read' | 'ask' | 'auto';

type Routine = ReturnType<typeof channelRoutines>[number];
type XAccount = Pick<
  Awaited<ReturnType<typeof getXReplyConnection>>,
  'connection' | 'manualXReplyReview'
>;

/** What each routine does, in the administrator's words. */
const activities: Record<string, { title: string; description: string }> = {
  [EMAIL_REPLY_ROUTINE]: {
    title: 'Reply to email',
    description: 'Reads the mail sent to its address and writes the replies.',
  },
  [X_REPLY_ROUTINE]: {
    title: 'Reply to mentions and comments',
    description: 'Notices when people mention the account or answer its posts, and replies.',
  },
  [X_DISCOVERY_ROUTINE]: {
    title: 'Find conversations to join',
    description: 'Searches X for posts on your topics and picks the ones worth answering.',
  },
  [X_PUBLISH_ROUTINE]: {
    title: 'Publish posts',
    description: 'Writes its own posts on a schedule you set.',
  },
  [X_DM_ROUTINE]: {
    title: 'Answer direct messages',
    description: 'Reads new messages sent to the account and replies.',
  },
  [followingRoutine]: {
    title: 'Follow the right people',
    description: 'Suggests accounts to follow and unfollow.',
  },
};

function missing(
  routine: string,
  sends: boolean,
  { connection, manualXReplyReview }: XAccount,
  enabledTools: ReadonlySet<string>,
) {
  if (routine === EMAIL_REPLY_ROUTINE) return undefined;
  // Searching uses the workspace's own access to X. Only answering needs the account.
  if (!connection) return 'Needs an X account';
  if (connection.revokedAt) return 'Reconnect the X account';
  if (routine === X_DM_ROUTINE && !connection.dmScopes)
    return 'Reconnect X to allow direct messages';
  if (routine === followingRoutine) {
    if (!connection.followScopes) return 'Reconnect X to allow following';
    return enabledTools.has('x.follow') || enabledTools.has('x.unfollow')
      ? undefined
      : 'Not allowed to follow yet';
  }
  if (!sends || manualXReplyReview) return undefined;
  if (routine === X_PUBLISH_ROUTINE)
    return enabledTools.has(X_POST_ACTION) ? undefined : 'Not allowed to post yet';
  if (routine === X_REPLY_ROUTINE || routine === X_DISCOVERY_ROUTINE) {
    if (!enabledTools.has(X_REPLY_ACTION)) return 'Not allowed to reply yet';
    if (!connection.aiReplyApprovedAt) return 'Needs X’s approval for AI replies';
  }
  return undefined;
}

/** The saved state of a routine, falling back to the channel settings it predates. */
export function routineState(
  routine: Routine,
  config: StoredAgentConfig,
  xAccount: XAccount,
  emailEnabled: boolean,
  approvals: ReadonlySet<string>,
  enabledTools: ReadonlySet<string>,
) {
  const { connection } = xAccount;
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
  const action = routine.id === X_DISCOVERY_ROUTINE ? X_REPLY_ACTION : routine.action;
  // Settings can hold every action of a kind for approval, whatever the activity says.
  const held =
    action !== undefined &&
    (approvals.has(action) ||
      (routine.id !== EMAIL_REPLY_ROUTINE &&
        channelAction(action)?.action.alwaysRequiresApproval === true));
  const mode =
    settings.mode ??
    (routine.id === X_DM_ROUTINE
      ? (connection?.dmReplyMode ?? 'disabled')
      : routine.id === X_PUBLISH_ROUTINE
        ? connection?.postAutomatic
          ? 'automatic'
          : 'approval'
        : held ||
            // Nothing was chosen and nothing is allowed, so allowing it starts with asking.
            (action === X_REPLY_ACTION && !enabledTools.has(X_REPLY_ACTION)) ||
            (action !== undefined && channelAction(action)?.action.alwaysRequiresApproval === true)
          ? 'approval'
          : 'automatic');
  const choice: ActivityMode =
    !enabled || (mode === 'disabled' && routine.publication)
      ? 'off'
      : mode === 'disabled'
        ? 'read'
        : mode === 'approval' || routine.id === followingRoutine
          ? 'ask'
          : 'auto';
  const problem = !enabled
    ? undefined
    : routine.id === EMAIL_REPLY_ROUTINE && !emailEnabled
      ? 'Needs an email address'
      : missing(routine.id, mode !== 'disabled', xAccount, enabledTools);
  const replies = action === X_REPLY_ACTION;
  const summary =
    choice === 'ask' || choice === 'auto'
      ? replies && xAccount.manualXReplyReview
        ? 'You post the replies'
        : choice === 'ask' || held
          ? 'Asks you first'
          : 'Works by itself'
      : choice === 'read'
        ? 'Only reads'
        : 'Off';
  const activity = activities[routine.id] ?? { title: routine.label, description: '' };
  return {
    ...activity,
    settings,
    enabled,
    mode,
    choice,
    summary,
    problem,
    /** Asked for by the activity itself, but held for approval by a rule in Settings. */
    held: held && choice === 'auto',
  };
}
export type RoutineState = ReturnType<typeof routineState>;
