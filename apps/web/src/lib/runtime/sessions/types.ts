import type { z } from 'zod';

import type { Tx } from '@/lib/db';
import type { CandidateAction } from '@/lib/policy/gateway';
import type { agentSessions } from '@/lib/schema';

export const SESSION_JOB_TYPE = 'session.run';

export type Session = typeof agentSessions.$inferSelect;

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

/**
 * The one contract every capability implements. `internal` tools only touch the session's own
 * state. `read` and `write` tools leave it, so they declare the action the policy gateway must
 * allow; the engine asks the gateway and `execute` runs only after it says yes.
 *
 * After a crash the engine repeats an unfinished `internal` or `read` call. It never repeats a
 * `write` that had started: the agent is told that the outcome is unknown.
 */
export type SessionTool<Input = unknown> = {
  name: string;
  description: string;
  input: z.ZodType<Input>;
  execute: (input: Input, run: ToolRun) => Promise<ToolOutcome>;
} & ({ effect: 'internal' } | { effect: 'read' | 'write'; action: (input: Input) => ToolAction });

/** Keeps each tool's own input type while letting tools share one list. */
export function sessionTool<Input>(definition: SessionTool<Input>) {
  return definition as unknown as SessionTool;
}
