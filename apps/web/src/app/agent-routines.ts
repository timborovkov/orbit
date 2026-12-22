import { type RoutineState, routineState } from '@/app/routine-summary';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import type { RoutineBoard } from '@/lib/server/routine-board';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type Routine = ReturnType<typeof channelRoutines>[number];

const order = [
  X_PUBLISH_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_REPLY_ROUTINE,
  X_DM_ROUTINE,
  followingRoutine,
  EMAIL_REPLY_ROUTINE,
];

export interface AgentRoutinesInput {
  lifecycle: LifecycleState;
  config: StoredAgentConfig;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  emailAddress?: string;
  approvalTools: string[];
  enabledTools: string[];
  board: RoutineBoard;
}

export type AgentRoutine = ReturnType<typeof agentRoutines>[number];

/** The agent's routines with their state and what each does next, for every view that lists them. */
export function agentRoutines({
  lifecycle,
  config,
  xAccount,
  emailAddress,
  approvalTools,
  enabledTools,
  board,
}: AgentRoutinesInput) {
  const approvals = new Set(approvalTools);
  const tools = new Set(enabledTools);
  return channelRoutines()
    .toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map((routine) => {
      const configured = routineState(
        routine,
        config,
        xAccount,
        Boolean(emailAddress),
        approvals,
        tools,
      );
      // Without credits nothing on X works, so this comes before what else is missing.
      const state =
        configured.choice !== 'off' &&
        !xAccount.connection?.revokedAt &&
        refusedForCredits(routine.id, xAccount.connection, board)
          ? { ...configured, problem: outOfCredits }
          : configured;
      const planned = board.planned.filter((run) => run.routineId === routine.id);
      return {
        routine,
        state,
        planned,
        tone: state.problem
          ? ('problem' as const)
          : state.choice === 'off'
            ? ('off' as const)
            : ('on' as const),
        line: routineLine(routine, state, planned, lifecycle),
      };
    });
}

export const outOfCredits = 'X API credits have run out';

/** Whether X turned down the last call this routine made because the balance is empty. */
function refusedForCredits(
  routineId: string,
  connection: AgentRoutinesInput['xAccount']['connection'],
  board: RoutineBoard,
) {
  if (routineId === X_DISCOVERY_ROUTINE) return board.search.error === X_OUT_OF_CREDITS;
  if (routineId === X_DM_ROUTINE) return connection?.dmPollResult === X_OUT_OF_CREDITS;
  return (
    routineId === X_REPLY_ROUTINE &&
    (connection?.mentionsPollResult === X_OUT_OF_CREDITS ||
      connection?.ownRepliesPollResult === X_OUT_OF_CREDITS)
  );
}

/** Where the thing a routine still needs can be given. */
export function problemHref(agentId: string, { routine, state }: AgentRoutine) {
  if (state.problem === outOfCredits || state.problem?.startsWith('Not allowed'))
    return routineHref(agentId, routine.id);
  return `/agents/${agentId}?tab=${routine.id === EMAIL_REPLY_ROUTINE ? 'email-channel' : 'x-channel'}`;
}

export function routineHref(agentId: string, id: string) {
  return `/agents/${agentId}?tab=routines&routine=${id}`;
}

/** What a routine does next: words, or a time that only the reader's clock can put in words. */
export type RoutineNext = string | { next: 'post' | 'check'; at: string };

function routineLine(
  routine: Routine,
  state: RoutineState,
  planned: RoutineBoard['planned'],
  lifecycle: LifecycleState,
): RoutineNext {
  if (state.choice === 'off') return 'Off';
  if (state.problem) return state.problem;
  if (!canAcceptBackgroundWork(lifecycle)) return 'On hold while the agent is paused';
  if (routine.id === EMAIL_REPLY_ROUTINE) return 'Answers as mail arrives';
  const publishing = routine.id === X_PUBLISH_ROUTINE;
  if (!planned.length) return publishing ? 'No regular posts' : 'Nothing planned yet';
  if (planned.some((run) => run.running)) return 'Working on it now';
  return { next: publishing ? 'post' : 'check', at: planned[0].at.toISOString() };
}
