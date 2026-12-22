import { type ActivityMode, routinePermissions } from '@/lib/routine-permissions';
import { channelAction, type channelRoutines } from '@/lib/runtime/channels/registry';
import type { AgentConfig } from '@/lib/runtime/config';
import {
  configuredRoutine,
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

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
    description: 'Writes its own posts when it has something worth saying.',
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

export const outOfCredits = 'X API credits have run out';

/**
 * Whether X refused the last call for lack of credits. Mentions and messages are looked up on a
 * schedule and each say how that went. Everything else spends the same credits.
 */
function unpaid(routine: string, connection: NonNullable<XAccount['connection']>) {
  const mentions =
    connection.mentionsEnabled &&
    [connection.mentionsPollResult, connection.ownRepliesPollResult].includes(X_OUT_OF_CREDITS);
  const messages = connection.dmEnabledAt && connection.dmPollResult === X_OUT_OF_CREDITS;
  if (routine === X_REPLY_ROUTINE) return mentions;
  if (routine === X_DM_ROUTINE) return messages;
  return mentions || messages;
}

function missing(routine: string, sends: boolean, { connection, manualXReplyReview }: XAccount) {
  if (routine === EMAIL_REPLY_ROUTINE) return undefined;
  if (!connection) return 'Needs an X account';
  if (connection.revokedAt) return 'Reconnect the X account';
  if (unpaid(routine, connection)) return outOfCredits;
  if (routine === X_DM_ROUTINE && !connection.dmScopes)
    return 'Reconnect X to allow direct messages';
  if (routine === followingRoutine && !connection.followScopes)
    return 'Reconnect X to allow following';
  if (!sends || manualXReplyReview) return undefined;
  return (routine === X_REPLY_ROUTINE || routine === X_DISCOVERY_ROUTINE) &&
    !connection.aiReplyApprovedAt
    ? 'Needs X’s approval for AI replies'
    : undefined;
}

/** Whether what comes in reaches the agent at all. It finds everything else itself. */
function watched(
  routine: Routine,
  config: AgentConfig,
  { connection }: XAccount,
  emailEnabled: boolean,
) {
  if (routine.id === EMAIL_REPLY_ROUTINE) return emailEnabled;
  if (routine.id === X_DM_ROUTINE) return Boolean(connection?.dmEnabledAt);
  if (routine.id === X_REPLY_ROUTINE)
    return configuredRoutine(config, routine.id).enabled ?? Boolean(connection?.mentionsEnabled);
  return true;
}

/** How much the agent may do of a kind of work, and what still stands in the way. */
export function routineState(
  routine: Routine,
  config: AgentConfig,
  xAccount: XAccount,
  emailEnabled: boolean,
  approvals: { own: ReadonlySet<string>; workspace: ReadonlySet<string> },
  enabledTools: ReadonlySet<string>,
) {
  const permissions = routinePermissions[routine.id] ?? [];
  const replies = routine.id === X_REPLY_ROUTINE || routine.id === X_DISCOVERY_ROUTINE;
  // An administrator who posts the replies by hand needs no permission for the agent to write them.
  const byHand = replies && xAccount.manualXReplyReview;
  const allowed =
    permissions.some((permission) => enabledTools.has(permission)) ||
    (byHand && !(routine.id === X_DISCOVERY_ROUTINE && config.xDiscoveryPaused));
  const asks =
    byHand ||
    permissions.some(
      (permission) =>
        approvals.own.has(permission) ||
        channelAction(permission)?.action.alwaysRequiresApproval === true,
    );
  const choice: ActivityMode = !watched(routine, config, xAccount, emailEnabled)
    ? 'off'
    : allowed
      ? asks
        ? 'ask'
        : 'auto'
      : routine.trigger === 'inbound'
        ? 'read'
        : 'off';
  /** Chosen to work by itself, but every such action in the workspace asks first. */
  const held =
    choice === 'auto' && permissions.some((permission) => approvals.workspace.has(permission));
  const summary = {
    off: 'Off',
    read: 'Only reads',
    ask: byHand ? 'You post the replies' : 'Asks you first',
    auto: held ? 'Asks you first' : 'Works by itself',
  }[choice];
  const activity = activities[routine.id] ?? { title: routine.label, description: '' };
  return {
    ...activity,
    settings: configuredRoutine(config, routine.id),
    choice,
    summary,
    problem: choice === 'off' ? undefined : missing(routine.id, choice !== 'read', xAccount),
    held,
    byHand,
  };
}
export type RoutineState = ReturnType<typeof routineState>;
