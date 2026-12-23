import type { RankedKnowledgeHit } from '@/lib/knowledge/types';
import type { MemoryRef } from '@/lib/runtime/memory/types';
import type { ResolvedModelProfile } from '@/lib/runtime/model-profiles';

/** A run asked a cheaper model whether to act before the main one answered. */
type RunStage = 'evaluator' | 'main';

export interface RunModelCall {
  channel: string | null;
  configurationId: string;
  stage: RunStage;
  generation: number;
  profile: ResolvedModelProfile;
}

/**
 * What the runs before sessions stored. Nothing writes these records any more; history views,
 * exports and evaluation cases still read them.
 */
export interface RunResult {
  steps: {
    stage: RunStage;
    model: string;
    decision: {
      relevant: boolean;
      priority: number;
      reason: string;
      actions: { type: string; reason: string; draft: string | null }[];
      answer?: string | null;
      citations?: number[];
      memoryCitations?: number[];
      webCitations?: number[];
      tregCitations?: number[];
    };
    inputTokens: number;
    outputTokens: number;
    costMicros?: number;
    replyFeedback?: {
      id: string;
      kind: 'posted' | 'edited' | 'conversation' | 'wording';
      cited: boolean;
    }[];
  }[];
  modelCalls?: RunModelCall[];
  actions: {
    type: string;
    reason: string;
    draft: string | null;
    intentId?: string;
    replyReviewId?: string;
    policy: 'allow' | 'deny' | 'needs-approval' | 'suppressed' | 'denied';
    effect: string;
  }[];
  knowledge?: {
    status: 'started' | 'allow' | 'deny' | 'failed';
    reason?: string;
    hits: RankedKnowledgeHit[];
  };
  treg?: { operation: string; excerpt: string }[];
  web?: { sources: { url: string; title: string; excerpt: string }[] };
  memory?: MemoryRef[];
  toolFixtures?: { tool: string; inputHash: string; output: unknown }[];
  skillVersions?: { skillId: string; name: string; version: number; loaded: boolean }[];
  mcpConnections?: {
    connectionId: string;
    name: string;
    status: 'ready' | 'error';
    error?: string;
    tools: string[];
  }[];
  toolCalls?: {
    tool: string;
    args: Record<string, unknown>;
    policy: 'allow' | 'deny' | 'needs-approval' | 'suppressed' | 'denied';
    result: unknown;
    error?: string;
  }[];
  error: string | null;
}

export function draftAnswerFromResult(result: RunResult) {
  const decision = result.steps.find((step) => step.stage === 'main')?.decision;
  const sources = [...new Set(decision?.citations ?? [])].flatMap((id) => {
    const hit = result.knowledge?.hits[id - 1];
    return hit ? [{ ...hit, id }] : [];
  });
  const memories = [...new Set(decision?.memoryCitations ?? [])].flatMap((id) => {
    const entry = result.memory?.[id - 1];
    return entry ? [entry] : [];
  });
  const webSources = [...new Set(decision?.webCitations ?? [])].flatMap((id) => {
    const entry = result.web?.sources[id - 1];
    return entry ? [{ ...entry, id }] : [];
  });
  const tregSources = [...new Set(decision?.tregCitations ?? [])].flatMap((id) => {
    const entry = result.treg?.[id - 1];
    return entry ? [{ id, ...entry }] : [];
  });
  const answer = decision?.answer?.trim();
  return answer ? { answer, sources, memories, webSources, tregSources } : null;
}

export function groundedAnswerFromResult(result: RunResult) {
  const answer = draftAnswerFromResult(result);
  return answer &&
    (answer.sources.length ||
      answer.memories.length ||
      answer.webSources.length ||
      answer.tregSources.length)
    ? answer
    : null;
}
