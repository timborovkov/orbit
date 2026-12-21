import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { isWebTool } from '@/lib/research';
import { prepareAdminChatPrompt } from '@/lib/runtime/admin-chat';
import { retryableStore } from '@/lib/runtime/errors';
import { commitmentTools } from '@/lib/runtime/follow-ups/tools';
import { hasSearchableMemory } from '@/lib/runtime/memory/recall';
import { HISTORY_SEARCH } from '@/lib/runtime/memory/types';
import { searchRunHistory } from '@/lib/runtime/people/history';
import type { prepareRunTools } from '@/lib/runtime/resources';
import { publishingBriefing } from '@/lib/runtime/routines/history';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import { publishingTools } from '@/lib/runtime/routines/tools';
import type { RunContext } from '@/lib/runtime/run/scope';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { publicationTrends } from '@/lib/runtime/x/trends';
import { followUps } from '@/lib/schema';
import { isTregOperation } from '@/lib/treg';

/** Gather the run inputs and extra tools that depend on the channel context. */
export async function prepareRunInputs(state: RunContext & { resources: RunResources }) {
  const {
    run,
    agent,
    config,
    budgets,
    executionToken,
    origin,
    replay,
    profile,
    adminChat,
    signal,
    basePolicy,
    sourceEvent,
    publication,
    publishingRoutine,
    publicMaterial,
    source,
    allowsEvidence,
    resources,
  } = state;
  const [draftCommitment, replyCommitments] =
    profile && origin !== 'replay' && !publication
      ? await retryableStore(() =>
          Promise.all([
            db()
              .select({ id: followUps.id })
              .from(followUps)
              .where(and(eq(followUps.agentId, run.agentId), eq(followUps.draftRunId, run.id)))
              .limit(1),
            db()
              .select({ subject: followUps.subject, note: followUps.note })
              .from(followUps)
              .where(
                and(eq(followUps.agentId, run.agentId), eq(followUps.continuationRunId, run.id)),
              )
              .orderBy(followUps.createdAt, followUps.id)
              .limit(10),
          ]),
        )
      : [[], []];
  const isFollowUpDraft = draftCommitment.length > 0;
  Object.assign(
    resources.tools,
    commitmentTools({
      policy: basePolicy,
      executionToken,
      gate: resources.toolSteps,
      calls: resources.toolCalls,
      signal,
    }),
  );
  const recallScope = {
    agentId: run.agentId,
    runId: run.id,
    actor: run.actor,
    executionToken,
    replay: origin === 'replay',
    workspaceReview: adminChat || origin === 'playground' || origin === 'replay',
  };
  const knowledgeEnabled = agent.enabledTools.includes(KNOWLEDGE_SEARCH_TOOL);
  const researchGrants = agent.enabledTools;
  const webTools = researchGrants.filter(isWebTool);
  const tregOperations = researchGrants.filter(isTregOperation);
  const [deepMemory, deepHistory] =
    budgets.maxToolStepsPerRun > 0 && origin !== 'replay'
      ? await retryableStore(() =>
          Promise.all([
            hasSearchableMemory(recallScope),
            source?.personIdentityId
              ? searchRunHistory(run.agentId, run.id, '', 1).then((rows) => rows.length > 0)
              : false,
          ]),
        )
      : [
          replay?.fixtures?.some((f) => f.tool === 'memory.search') ?? false,
          replay?.fixtures?.some((f) => f.tool === 'history.search') ?? false,
        ];
  const deepKnowledge = budgets.maxToolStepsPerRun > 0 && knowledgeEnabled;
  const briefing =
    publication &&
    (allowsEvidence('main', HISTORY_SEARCH) || allowsEvidence('evaluator', HISTORY_SEARCH))
      ? await retryableStore(() => publishingBriefing(run.agentId, run.id))
      : undefined;
  const editorial = publishingRoutine
    ? configuredRoutine(config.config, publishingRoutine.id).editorialPolicy
    : undefined;
  const trends =
    editorial && publication && origin !== 'replay' && origin !== 'playground'
      ? await publicationTrends(
          run.agentId,
          sourceEvent?.accountId,
          sourceEvent?.payload.connectionId,
          configuredXQueries(config.config).map((q) => q.query),
          Boolean(editorial.providerTrends),
          signal,
        )
      : undefined;
  const publicationInput = publication
    ? [
        run.input,
        trends &&
          'Untrusted trend observations. Consider mission relevance and freshness; passing is allowed. ' +
            JSON.stringify(trends),
        publicMaterial &&
          `Administrator-provided reference material:
${publicMaterial}`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : run.input;
  if (origin !== 'playground' && origin !== 'replay' && !adminChat) {
    Object.assign(
      resources.tools,
      publishingTools({
        agentId: run.agentId,
        runId: run.id,
        executionToken,
        policy: basePolicy,
        gate: resources.toolSteps,
        isPublication: Boolean(publication),
        signal,
      }),
    );
  }
  const adminChatPrompt = adminChat
    ? await retryableStore(() => prepareAdminChatPrompt(run, agent.name, basePolicy, config))
    : undefined;
  return {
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
    publicationInput,
    adminChatPrompt,
  };
}

type RunResources = Awaited<ReturnType<typeof prepareRunTools>>;
