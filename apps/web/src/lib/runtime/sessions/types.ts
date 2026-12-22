import type { z } from 'zod';

import type { Tx } from '@/lib/db';
import type { CandidateAction } from '@/lib/policy/gateway';
import type { AgentConfig } from '@/lib/runtime/config';
import type { agents, agentSessions } from '@/lib/schema';

export const SESSION_JOB_TYPE = 'session.run';

export type Session = typeof agentSessions.$inferSelect;

/**
 * Whether this session works on a saved evaluation case, itself or for its parent. Only such
 * sessions carry a memory snapshot.
 */
export function inEvaluation({ kind, memorySnapshot }: Pick<Session, 'kind' | 'memorySnapshot'>) {
  return kind === 'evaluation' || memorySnapshot !== null;
}

/** Everything a tool may rely on while it runs. */
export interface ToolRun {
  session: Session;
  /** The same for every attempt at one call, so a repeated write is recognised. */
  key: string;
  /** Proves that this worker still holds the session. */
  token: string;
  signal: AbortSignal;
  /** Change the session's own state. Fails when another worker has taken over. */
  update: <T>(work: (tx: Tx, session: Session) => Promise<T>) => Promise<T>;
}

/** A run of a call that the policy gateway allowed. */
export interface AuthorizedRun extends ToolRun {
  /** The recorded action, for records that belong to it. */
  intentId: string;
}

/** What the session does next, once every call in the step has finished. */
export type SessionControl =
  { type: 'sleep'; minutes: number; reason: string } | { type: 'finish'; report: string };

export interface ToolOutcome {
  /** Shown to the model. Known failures are returned as `{ error }` rather than thrown. */
  result: unknown;
  control?: SessionControl;
}

/** The action a tool asks the policy gateway to decide on. The engine adds the rest. */
type ToolAction = Omit<
  CandidateAction,
  'readOnly' | 'idempotencyKey' | 'executionToken' | 'preliminary' | 'toolStage'
>;

type Refusal = { error: string };
type MaybePromise<T> = T | Promise<T>;

/** One write for Orbit to deliver in the background, bound to its verified target. */
export interface OutboundProposal {
  /**
   * `idempotencyKey` names the target, such as the post replied to, so that the agent never acts
   * on it twice whatever path it takes. Without one, only a retry of this call is recognised.
   */
  candidate: ToolAction & { idempotencyKey?: string };
  /**
   * When Orbit recorded what this answers. Delivery then waits for the agent's response delay,
   * so that a newer message can still change the answer.
   */
  respondsTo?: Date;
  /** Runs in the same transaction, whatever the decision, to link the domain's own record. */
  onRecorded?: (intentId: string) => Promise<void>;
}

/**
 * The one contract every capability implements.
 *
 * - `internal` only touches the session's own state.
 * - `read` and `write` leave it. They declare the action the policy gateway must allow, and
 *   `execute` runs only after it says yes.
 * - `outbound` is a write to people or public places. `propose` resolves and validates the target;
 *   the engine asks the gateway and queues the delivery in the same transaction. The outcome
 *   reaches the agent's inbox later.
 *
 * After a crash the engine repeats an unfinished call, except a `write` or a `once` read that had
 * started: the agent is told that its outcome is unknown.
 */
export type SessionTool<Input = unknown> = {
  name: string;
  description: string;
  input: z.ZodType<Input>;
} & (
  | { effect: 'internal'; execute: (input: Input, run: ToolRun) => Promise<ToolOutcome> }
  | {
      effect: 'read' | 'write';
      /** A lookup that can have side effects, such as browsing a site that lets the agent act. */
      once?: boolean;
      action: (input: Input) => MaybePromise<ToolAction | Refusal>;
      execute: (input: Input, run: AuthorizedRun) => Promise<ToolOutcome>;
    }
  | {
      effect: 'outbound';
      propose: (tx: Tx, input: Input, run: ToolRun) => Promise<OutboundProposal | Refusal>;
    }
);

/** Keeps each tool's own input type while letting tools share one list. */
export function sessionTool<Input>(definition: SessionTool<Input>) {
  return definition as unknown as SessionTool;
}

export interface ToolContext {
  session: Session;
  agent: typeof agents.$inferSelect;
  config: AgentConfig;
  signal: AbortSignal;
}

/**
 * What one connector offers this session, loaded once for each turn. Offer only what the agent
 * was granted; the gateway checks the grant again on every call. A connector that is unavailable
 * returns nothing instead of failing the session.
 */
export type ToolSource = (
  context: ToolContext,
) => MaybePromise<
  readonly SessionTool[] | { tools: readonly SessionTool[]; close: () => Promise<void> }
>;
