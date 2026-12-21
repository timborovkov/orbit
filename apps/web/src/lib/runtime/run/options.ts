import { createHash } from 'node:crypto';

import { BudgetError, isBudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { BROWSER_TASK } from '@/lib/runtime/browser/work';
import { channelProposalTypes } from '@/lib/runtime/channels/registry';
import { retryableStore } from '@/lib/runtime/errors';
import { publishingFeed } from '@/lib/runtime/feeds/tool';
import {
  consumeKnowledgeToolStep,
  recordKnowledgeToolCall,
} from '@/lib/runtime/knowledge/tool-step';
import { recallRunMemories } from '@/lib/runtime/memory/recall';
import { verifiedMemoryCandidates } from '@/lib/runtime/memory/store';
import { memoryCaptureOrigin } from '@/lib/runtime/memory/types';
import { loadRelationshipContext, storeRelationshipNote } from '@/lib/runtime/people/history';
import { configuredRoutine, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { createActionHandler } from '@/lib/runtime/run/actions';
import { updateIfOwned } from '@/lib/runtime/run/ownership';
import type { PreparedRun, RunScope } from '@/lib/runtime/run/scope';
import type { simulate, SimulateOptions } from '@/lib/runtime/simulation';
import { reportFailure } from '@/lib/runtime/telemetry';
import { availableStageTools } from '@/lib/runtime/tool-availability';
import { modelToolStage } from '@/lib/runtime/tool-context';
import { agentLookupTools } from '@/lib/runtime/tools/agent-lookups';
import { nativeTools } from '@/lib/runtime/tools/native';
import { dmReplyPrompt } from '@/lib/runtime/x/dm/input';
import { storedPostMedia } from '@/lib/runtime/x/post-media';
import { publicationFormatInstructions } from '@/lib/runtime/x/publication-input';
import { loadReplyFeedback } from '@/lib/runtime/x/reply-feedback';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { isCatalogCapability } from '@/lib/treg';

function idempotencyKey(parts: string[]) {
  return createHash('sha256').update(parts.join(':')).digest('hex');
}

/** Persist a partial result, and any relationship note, while this claim owns the run. */
export function checkpointRun(state: RunScope): Parameters<typeof simulate>[3] {
  const { run, executionToken, origin } = state;
  return async (partial, note) => {
    const updated = await retryableStore(() => {
      if (!note || !memoryCaptureOrigin(origin)) {
        return updateIfOwned(run.id, executionToken, { result: partial });
      }
      return db().transaction(async (tx) => {
        const owned = await updateIfOwned(run.id, executionToken, { result: partial }, tx);
        if (owned.length) await storeRelationshipNote(tx, run.agentId, run.id, note);
        return owned;
      });
    });
    if (!updated.length) throw new BudgetError('cancelled');
  };
}

/** Wire the run's channel context, evidence sources and tools into simulate. */
export function simulationOptions(
  state: PreparedRun,
  prepare: NonNullable<SimulateOptions['prepare']>,
): SimulateOptions {
  const {
    run,
    agent,
    config,
    budgets,
    executionToken,
    origin,
    replay,
    adapter,
    profile,
    channelMode,
    adminChat,
    signal,
    failureCorrelation,
    checkpointed,
    basePolicy,
    sourceEvent,
    publication,
    following,
    publishingRoutine,
    dmReplay,
    xChannel,
    xReplyEnabled,
    source,
    channelThread,
    allowsEvidence,
    recallQuery,
    replyCommitments,
    isFollowUpDraft,
    recallScope,
    knowledgeEnabled,
    webTools,
    tregOperations,
    deepMemory,
    deepHistory,
    deepKnowledge,
    briefing,
    editorial,
    adminChatPrompt,
    resources,
  } = state;
  return {
    adminChatPrompt,
    dmReplyPrompt: dmReplay ? dmReplyPrompt(config.config) : undefined,
    channelMode,
    followingReview: following?.daily,
    replyFeedback:
      xChannel && !publication && sourceEvent?.payload.kind !== 'following'
        ? (stage) =>
            retryableStore(() =>
              loadReplyFeedback(run.agentId, stage, recallQuery, replay?.xReplyFeedback?.[stage]),
            )
        : undefined,
    modelChannel:
      adapter && origin !== 'playground'
        ? { id: adapter.id, stages: adapter.run.stages }
        : undefined,
    publicationInstruction: editorial?.formats?.length
      ? publicationFormatInstructions(editorial.formats)
      : publication?.instruction,
    readPublishingFeed:
      publication &&
      xChannel &&
      origin === 'discovery' &&
      sourceEvent?.accountId &&
      typeof sourceEvent.payload.connectionId === 'string' &&
      agent.enabledTools.includes('social.feed') &&
      allowsEvidence('main', 'social.feed')
        ? () =>
            modelToolStage.run('main', () =>
              publishingFeed(
                {
                  policy: basePolicy,
                  executionToken,
                  signal,
                  gate: resources.toolSteps,
                  calls: resources.toolCalls,
                },
                sourceEvent.accountId!,
                String(sourceEvent.payload.connectionId),
              ),
            )
        : undefined,
    publicationBriefing: briefing,
    publishingGuidance: publication
      ? [
          (publishingRoutine &&
            configuredRoutine(config.config, publishingRoutine.id).publishingInstructions) ||
            config.config.instructions,
          editorial
            ? 'Consult recent publications before choosing a topic, format and time. Weekly targets and format mix are preferences. Pass if no idea merits publication. Publishing policy: ' +
              JSON.stringify(editorial)
            : undefined,
        ]
          .filter(Boolean)
          .join('\n')
      : undefined,
    postMedia:
      xChannel && configuredRoutine(config.config, X_REPLY_ROUTINE).inspectPublicMedia
        ? storedPostMedia.safeParse(sourceEvent?.payload.mediaContext).data
        : undefined,
    channelThread,
    followUpDraft: isFollowUpDraft,
    replyCommitments,
    actionTypes: publication
      ? [publication.actionType]
      : xReplyEnabled
        ? [X_REPLY_ACTION]
        : channelProposalTypes(adapter, sourceEvent?.payload.kind, basePolicy.enabledTools),
    memoryCapture: source
      ? {
          source: source.text,
          hasAuthor: source.personIdentityId !== null,
          verify: (candidates) => verifiedMemoryCandidates(candidates, source),
        }
      : undefined,
    allowsEvidence,
    recallMemory:
      adminChat ||
      dmReplay ||
      !(allowsEvidence('main', 'memory.search') || allowsEvidence('evaluator', 'memory.search'))
        ? undefined
        : async (requestSignal) => {
            try {
              return await modelToolStage.run(
                allowsEvidence('main', 'memory.search') ? 'main' : 'evaluator',
                () =>
                  retryableStore(() =>
                    recallRunMemories({
                      ...recallScope,
                      query: recallQuery,
                      signal: requestSignal,
                    }),
                  ),
              );
            } catch (error) {
              if (isBudgetError(error) || requestSignal.aborted || origin === 'replay') throw error;
              reportFailure('worker.runtime', failureCorrelation(), error);
              return [];
            }
          },
    summarizeRelationship: Boolean(source),
    loadRelationshipContext: source
      ? () => retryableStore(() => loadRelationshipContext(run.agentId, run.id))
      : undefined,
    maxToolSteps: budgets.maxToolStepsPerRun,
    signal,
    initial: checkpointed,
    skillCatalog: resources.skillCatalog,
    tools: resources.tools,
    filterTools: (stage, tools, result) =>
      availableStageTools(basePolicy, resources.mcpConnections, stage, tools, {
        result,
        gate: resources.toolSteps,
        fixtures: origin === 'replay' ? (replay?.fixtures ?? []) : undefined,
      }),
    skillsForStage: resources.skillsForStage,
    retrievalTools:
      deepMemory ||
      agent.enabledTools.some((t) => ['social.feed', 'x.follow', 'x.unfollow'].includes(t)) ||
      deepHistory ||
      deepKnowledge ||
      webTools.length ||
      tregOperations.length ||
      agent.enabledTools.some(isCatalogCapability) ||
      agent.enabledTools.includes(BROWSER_TASK)
        ? (result, requestSignal) => ({
            ...agentLookupTools({
              following,
              run: recallScope,
              policy: basePolicy,
              result,
              signal: requestSignal,
              resources,
              memory: deepMemory,
              history: deepHistory,
              knowledge: deepKnowledge,
              web: webTools,
              treg: tregOperations,
              seeds: agent.webResearchSeeds,
            }),
          })
        : undefined,
    skillVersions: resources.skillVersions,
    mcpConnections: resources.mcpConnections,
    toolCalls: resources.toolCalls,
    retrieveKnowledge:
      !adminChat &&
      !dmReplay &&
      !publication &&
      knowledgeEnabled &&
      allowsEvidence('main', KNOWLEDGE_SEARCH_TOOL)
        ? async (requestSignal) => {
            const query = (
              profile?.knowledgeQuery?.(run.input) ??
              source?.text.join('\n') ??
              run.input
            ).slice(0, 2000);
            if (!query) return { status: 'deny', reason: 'No text to search.', hits: [] };
            const args = { query, limit: 4 };
            const slot = consumeKnowledgeToolStep(resources.toolSteps, resources.toolCalls, args);
            if (!slot.ok) {
              return { status: 'deny', reason: slot.reason, hits: [] };
            }
            try {
              const { policy, result: searchResult } = await nativeTools[KNOWLEDGE_SEARCH_TOOL]({
                actor: run.actor,
                agentId: run.agentId,
                runId: run.id,
                query,
                limit: 4,
                idempotencyKey: idempotencyKey([run.id, KNOWLEDGE_SEARCH_TOOL]),
                execution: { runId: run.id, token: executionToken, signal: requestSignal },
              });
              const status = policy.decision === 'allow' ? 'allow' : 'deny';
              recordKnowledgeToolCall(resources.toolCalls, args, {
                policy: status,
                result: searchResult ? { hitCount: searchResult.hits.length } : null,
                error: status === 'allow' ? undefined : policy.reasons.join(' '),
              });
              return {
                status,
                reason: policy.reasons.join(' '),
                hits: searchResult?.hits ?? [],
              };
            } catch (error) {
              if (isBudgetError(error) || requestSignal.aborted) throw error;
              reportFailure('worker.runtime', failureCorrelation(), error);
              const reason =
                'Knowledge retrieval failed. Check the agent’s library and OpenRouter connection.';
              recordKnowledgeToolCall(resources.toolCalls, args, {
                policy: 'deny',
                result: null,
                error: reason,
              });
              return {
                status: 'failed',
                reason,
                hits: [],
              };
            }
          }
        : undefined,
    prepare,
    onActions: createActionHandler(state),
  };
}
