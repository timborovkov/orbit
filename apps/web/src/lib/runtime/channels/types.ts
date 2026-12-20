import type { Tx } from '@/lib/db';
import type { ConsentScope } from '@/lib/policy/scopes';
import type { JobRecord } from '@/lib/queue/types';
import type { AgentConfig } from '@/lib/runtime/config';
import type { CommitmentAnchor } from '@/lib/runtime/follow-ups/types';
import type { ModelStage } from '@/lib/runtime/model-profiles';
import type { PublicationCounts } from '@/lib/runtime/routines/metrics';
import type { ChannelRoutine } from '@/lib/runtime/routines/settings';
import type { SimulationResult } from '@/lib/runtime/simulation';
import type { actionIntents, outboundActions, runs } from '@/lib/schema';

export type ChannelRunMode = 'draft' | 'evaluate';

type CompletedChannelRun = {
  agentId: string;
  runId: string;
  actor: string;
  result: SimulationResult;
};

type DeliveryOutcome =
  | { ok: true; id: string; threadSegment?: { last: boolean }; raw: Record<string, unknown> }
  | { ok: false; retryable: boolean; retryAt?: Date; error: string; raw?: Record<string, unknown> };

export type OutboundRow = typeof outboundActions.$inferSelect;
export type ActionIntent = typeof actionIntents.$inferSelect;
type PreparedDelivery = {
  recipients: string[];
  provider?: string;
  send: (signal: AbortSignal) => Promise<DeliveryOutcome>;
};

export interface ChannelAction {
  type: string;
  label?: string;
  provider: string;
  activity?: {
    providerIdLabel: string;
    externalLabel: string;
    fixtureProvider?: string;
  };
  alwaysRequiresApproval: boolean;
  /** Keep editable proposals in Shadow for actions that can run automatically in Live. */
  reviewInShadow?: boolean;
  /** An approval created outside a channel run. */
  standalone?: boolean;
  /** This provider does not support idempotency keys for writes. */
  requiresDispatchMarker?: boolean;
  /** Retry only while a provider can still deduplicate an earlier attempt. */
  idempotencyWindowMs?: number;
  consentScope?: ConsentScope;
  /** Existing channels may use an equivalent provider-specific agent grant. */
  usesProviderGrant?: boolean;
  /** Compatibility for already-queued jobs and their workers. */
  jobType?: string;
  legacyReferences?: (
    intent: ActionIntent,
  ) => Partial<Pick<OutboundRow, 'emailMessageId' | 'threadId'>>;
  validateApproval?: (tx: Tx, intent: ActionIntent) => Promise<string | undefined>;
  /** Commit rotated credentials before entering the provider write transaction. */
  refreshCredentials?: (tx: Tx, outbound: OutboundRow) => Promise<void>;
  reserveDispatch?: (tx: Tx, outbound: OutboundRow) => Promise<string | undefined>;
  releaseBeforeSend?: (tx: Tx, outbound: OutboundRow) => Promise<void>;
  /**
   * Long provider work that must not hold dispatch locks. It prepares outside a transaction and
   * calls processOutboundJob with an override whose send makes the final provider write.
   */
  dispatch?: ChannelJobHandler;
  prepareDelivery: (
    tx: Tx,
    outbound: OutboundRow,
    intent: ActionIntent,
  ) => Promise<PreparedDelivery | { error: string; deferUntil?: Date }>;
}

export type ChannelJobHandler = (
  job: JobRecord,
  signal: AbortSignal,
) => Promise<{ deferUntil: Date } | void>;

export interface ChannelAdapter {
  id: string;
  label: string;
  /** Resolves rows created before the channel field was introduced. */
  legacyOrigin?: Extract<typeof runs.$inferSelect.origin, 'email' | 'discovery'>;
  activity?: {
    receivedLabel: string;
    sentLabel?: string;
    externalHref?: (externalId: string) => string | null;
  };
  run: {
    mode: ChannelRunMode;
    stages: readonly ModelStage[];
    modelLabel?: string;
    proposalTypes?: readonly string[];
    selectProposalTypes?: (
      sourceKind: unknown,
      enabledTools: readonly string[],
    ) => readonly string[];
    jobType?: string;
    allowContentCapture?: boolean;
    knowledgeQuery?: (input: string) => string;
    recallQuery?: (input: string) => string;
    evaluationInput?: (
      tx: Tx,
      agentId: string,
      sourceId: string,
    ) => Promise<{ input: string; runId: string | null } | null>;
    complete?: (input: CompletedChannelRun) => Promise<unknown>;
    recover?: (input: CompletedChannelRun) => Promise<unknown>;
  };
  /** Draft-capable channels can prepare a reviewable follow-up for a stored conversation. */
  followUp?: {
    actionType: string;
    prepare: (
      tx: Tx,
      anchor: CommitmentAnchor,
      commitment: { subject: string; note: string },
    ) => Promise<{
      input: string;
      recipients: string[];
      payload: Record<string, unknown>;
    } | null>;
  };
  /** A provider's original publication and performance capabilities. */
  publication?: {
    actionType: string;
    minimumIntervalHours?: number;
    validateDraft: (draft: string | null) => boolean;
    instruction: string;
    readMetrics?: (
      intent: ActionIntent,
      providerId: string,
      signal: AbortSignal,
    ) => Promise<PublicationCounts | null>;
  };
  actions?: readonly ChannelAction[];
  routines?: readonly ChannelRoutine[];
  schedule?: (tx: Tx, agentId: string, config: AgentConfig) => Promise<unknown>;
  jobs?: (workerId: string) => Record<string, ChannelJobHandler>;
}
