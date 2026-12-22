import 'server-only';
import { and, desc, eq, inArray } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { channelAdapter, channelItemHref, channelLabel } from '@/lib/runtime/channels/registry';
import {
  agents,
  configurations,
  evaluationCases,
  evaluationComparisons,
  runs,
  sourceEvents,
} from '@/lib/schema';
import { getSessionView } from '@/lib/server/session-queries';
import { versionSummaries } from '@/lib/server/version-refs';

const caseSourceSelection = {
  sourceProvider: sourceEvents.provider,
  sourceProviderId: sourceEvents.providerEventId,
};

const caseSourceJoin = and(
  eq(sourceEvents.runId, evaluationCases.sourceRunId),
  eq(sourceEvents.agentId, evaluationCases.agentId),
);

export async function listEvaluationWorkspace(agentId?: string) {
  await requireAdmin();
  const database = db();

  const caseFilter = agentId ? and(eq(evaluationCases.agentId, agentId)) : undefined;
  const comparisonFilter = agentId ? and(eq(evaluationComparisons.agentId, agentId)) : undefined;

  const [agentRows, cases, comparisons, versionRows] = await Promise.all([
    database.select({ id: agents.id, name: agents.name }).from(agents).orderBy(agents.name),
    database
      .select({
        id: evaluationCases.id,
        agentId: evaluationCases.agentId,
        title: evaluationCases.title,
        sourceKind: evaluationCases.sourceKind,
        sourceChannel: evaluationCases.sourceChannel,
        ...caseSourceSelection,
        events: evaluationCases.events,
        createdAt: evaluationCases.createdAt,
        agentName: agents.name,
      })
      .from(evaluationCases)
      .innerJoin(agents, eq(agents.id, evaluationCases.agentId))
      .leftJoin(sourceEvents, caseSourceJoin)
      .where(caseFilter)
      .orderBy(desc(evaluationCases.createdAt))
      .limit(100),
    database
      .select({
        id: evaluationComparisons.id,
        agentId: evaluationComparisons.agentId,
        caseId: evaluationComparisons.caseId,
        status: evaluationComparisons.status,
        createdAt: evaluationComparisons.createdAt,
        finishedAt: evaluationComparisons.finishedAt,
        error: evaluationComparisons.error,
        agentName: agents.name,
        caseTitle: evaluationCases.title,
      })
      .from(evaluationComparisons)
      .innerJoin(agents, eq(agents.id, evaluationComparisons.agentId))
      .innerJoin(evaluationCases, eq(evaluationCases.id, evaluationComparisons.caseId))
      .where(comparisonFilter)
      .orderBy(desc(evaluationComparisons.createdAt))
      .limit(100),
    versionSummaries(agentId),
  ]);

  return {
    agents: agentRows,
    cases: cases.map(({ sourceProvider, sourceProviderId, events, ...row }) => {
      const id = row.sourceChannel ?? channelAdapter(row.sourceKind)?.id;
      return {
        ...row,
        input: events.map(({ body }) => body).join('\n\n'),
        sourceLabel: id ? channelLabel(id) : 'Try-out',
        externalSourceHref: channelItemHref(sourceProvider, sourceProviderId),
      };
    }),
    comparisons,
    versions: versionRows,
  };
}

export async function getEvaluationComparison(comparisonId: string) {
  await requireAdmin();
  const database = db();

  const comparison = (
    await database
      .select({
        id: evaluationComparisons.id,
        agentId: evaluationComparisons.agentId,
        caseId: evaluationComparisons.caseId,
        status: evaluationComparisons.status,
        createdAt: evaluationComparisons.createdAt,
        finishedAt: evaluationComparisons.finishedAt,
        error: evaluationComparisons.error,
        leftConfigurationId: evaluationComparisons.leftConfigurationId,
        leftTag: evaluationComparisons.leftTag,
        rightTag: evaluationComparisons.rightTag,
        rightConfigurationId: evaluationComparisons.rightConfigurationId,
        leftRunId: evaluationComparisons.leftRunId,
        rightRunId: evaluationComparisons.rightRunId,
        leftSessionId: evaluationComparisons.leftSessionId,
        rightSessionId: evaluationComparisons.rightSessionId,
        agentName: agents.name,
        caseTitle: evaluationCases.title,
        caseEvents: evaluationCases.events,
        caseSourceChannel: evaluationCases.sourceChannel,
        caseSourceKind: evaluationCases.sourceKind,
        ...caseSourceSelection,
      })
      .from(evaluationComparisons)
      .innerJoin(agents, eq(agents.id, evaluationComparisons.agentId))
      .innerJoin(evaluationCases, eq(evaluationCases.id, evaluationComparisons.caseId))
      .leftJoin(sourceEvents, caseSourceJoin)
      .where(eq(evaluationComparisons.id, comparisonId))
  ).at(0);

  if (!comparison) return null;

  const versionRows = await database
    .select({
      id: configurations.id,
      version: configurations.version,
      config: configurations.config,
    })
    .from(configurations)
    .where(
      and(
        eq(configurations.agentId, comparison.agentId),
        inArray(configurations.id, [
          comparison.leftConfigurationId,
          comparison.rightConfigurationId,
        ]),
      ),
    );

  const versionFor = (id: string) => versionRows.find((row) => row.id === id);

  const loadRun = async (runId: string | null) => {
    if (!runId) return null;
    return (await database.select().from(runs).where(eq(runs.id, runId))).at(0) ?? null;
  };

  const loadSession = async (sessionId: string | null) =>
    sessionId ? await getSessionView(sessionId) : null;

  // Comparisons made before sessions keep the runs they produced.
  const [leftRun, rightRun, leftSession, rightSession] = await Promise.all([
    loadRun(comparison.leftRunId),
    loadRun(comparison.rightRunId),
    loadSession(comparison.leftSessionId),
    loadSession(comparison.rightSessionId),
  ]);

  const leftVersion = versionFor(comparison.leftConfigurationId);
  const rightVersion = versionFor(comparison.rightConfigurationId);
  const channelId = comparison.caseSourceChannel ?? channelAdapter(comparison.caseSourceKind)?.id;

  return {
    comparison,
    sourceLabel: channelId ? channelLabel(channelId) : 'Try-out',
    externalSourceHref: channelItemHref(comparison.sourceProvider, comparison.sourceProviderId),
    preferDraftAnswer: channelAdapter(channelId)?.run.mode === 'draft',
    left: {
      configurationId: comparison.leftConfigurationId,
      version: leftVersion?.version ?? null,
      configName: comparison.leftTag ?? leftVersion?.config.name ?? '',
      run: leftRun,
      session: leftSession,
    },
    right: {
      configurationId: comparison.rightConfigurationId,
      version: rightVersion?.version ?? null,
      configName: comparison.rightTag ?? rightVersion?.config.name ?? '',
      run: rightRun,
      session: rightSession,
    },
  };
}
