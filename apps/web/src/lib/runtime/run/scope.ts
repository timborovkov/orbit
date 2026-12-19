import type { channelForRun } from '@/lib/runtime/channels/registry';
import type { prepareRunTools } from '@/lib/runtime/resources';
import type { ClaimedRun, SimulationJobClaim } from '@/lib/runtime/run/claim';
import type { loadRunContext } from '@/lib/runtime/run/context';
import type { prepareRunInputs } from '@/lib/runtime/run/inputs';
import type { ModelCall, SimulationResult } from '@/lib/runtime/simulation';
import type { createRunTelemetry, reportFailure } from '@/lib/runtime/telemetry';
import type { ReplyFeedbackSnapshot } from '@/lib/runtime/x/reply-feedback';
import type { runs } from '@/lib/schema';

/** Evaluation replays supply a case's drafting behaviour and recall text without changing its safety origin. */
export type ReplayOptions = {
  fixtures?: SimulationResult['toolFixtures'];
  channel?: string | null;
  recallQuery: string;
  xReplyFeedback?: ReplyFeedbackSnapshot;
};

/** A claimed run with its deadline, telemetry and channel adapter resolved. */
export type RunBase = ClaimedRun & {
  origin: typeof runs.$inferSelect.origin;
  claim?: SimulationJobClaim;
  replay?: ReplayOptions;
  adapter: ReturnType<typeof channelForRun>;
  profile: NonNullable<ReturnType<typeof channelForRun>>['run'] | undefined;
  channelMode: NonNullable<ReturnType<typeof channelForRun>>['run']['mode'] | undefined;
  adminChat: boolean;
  signal: AbortSignal;
  startedAt: Date;
  telemetry: ReturnType<typeof createRunTelemetry>;
  failureCorrelation: (extra?: {
    stage?: 'evaluator' | 'main';
  }) => Parameters<typeof reportFailure>[1];
  /** Thrown by the model gate after it reschedules a throttled discovery stage. */
  deferred: Error;
};

export type RunScope = RunBase & {
  call: ModelCall;
  checkpointed: SimulationResult | undefined;
};

export type RunContext = RunScope & NonNullable<Awaited<ReturnType<typeof loadRunContext>>>;

export type PreparedRun = RunContext & {
  resources: Awaited<ReturnType<typeof prepareRunTools>>;
} & Awaited<ReturnType<typeof prepareRunInputs>>;

/** Telemetry status shared by the stages that decide how a run ended. */
export type RunOutcome = { statusMessage?: string };
