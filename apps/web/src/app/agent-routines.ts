import { outOfCredits, type RoutineState, routineState } from '@/app/routine-summary';
import { agentLinks } from '@/lib/agent-links';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { AgentConfig } from '@/lib/runtime/config';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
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
  config: AgentConfig;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  emailAddress?: string;
  approvalTools: string[];
  /** Actions that ask first for every agent of the workspace. */
  workspaceApprovalTools: string[];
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
  workspaceApprovalTools,
  enabledTools,
  board,
}: AgentRoutinesInput) {
  const approvals = { own: new Set(approvalTools), workspace: new Set(workspaceApprovalTools) };
  const tools = new Set(enabledTools);
  return channelRoutines()
    .toSorted((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
    .map((routine) => {
      const state = routineState(
        routine,
        config,
        xAccount,
        Boolean(emailAddress),
        approvals,
        tools,
      );
      const schedules = board.schedules.filter(({ routineId }) => routineId === routine.id);
      return {
        routine,
        state,
        schedules,
        tone: state.problem
          ? ('problem' as const)
          : state.choice === 'off'
            ? ('off' as const)
            : ('on' as const),
        line: routineLine(routine, state, schedules, lifecycle),
      };
    });
}

/** The panel of the X account, where whatever a routine still needs from X can be given. */
export const X_ACCOUNT_PANEL = 'x-account';

/** Where the thing a routine still needs can be given. */
export function problemHref(agentId: string, { routine, state }: AgentRoutine) {
  // Only X can take the money, and the ability itself says so with the way there.
  if (state.problem === outOfCredits) return agentLinks.ability(agentId, routine.id);
  return routine.id === EMAIL_REPLY_ROUTINE
    ? agentLinks.abilities(agentId, 'email')
    : agentLinks.ability(agentId, X_ACCOUNT_PANEL);
}

/** What a routine does next: words, or a time that only the reader's clock can put in words. */
export type RoutineNext = string | { at: string };

function routineLine(
  routine: Routine,
  state: RoutineState,
  schedules: RoutineBoard['schedules'],
  lifecycle: LifecycleState,
): RoutineNext {
  if (state.choice === 'off') return 'Off';
  if (state.problem) return state.problem;
  if (!canAcceptBackgroundWork(lifecycle)) return 'On hold while the agent is paused';
  if (schedules.length) return { at: schedules[0].nextAt.toISOString() };
  if (routine.trigger === 'inbound')
    return state.choice === 'read' ? 'Reads what arrives' : 'Answers what arrives';
  return 'When it sees a good moment';
}
