import 'server-only';

import { and, desc, eq, gt, inArray, ne, or, sql } from 'drizzle-orm';

import { agentLinks } from '@/lib/agent-links';
import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { ACTIVE_CRAWL_STATES } from '@/lib/research';
import { runTitle } from '@/lib/run-status';
import { channelForRun, channelItemHref } from '@/lib/runtime/channels/registry';
import {
  jobs,
  personIdentities,
  runMemoryEvidence,
  runs,
  sourceEvents,
  webCrawls,
} from '@/lib/schema';

/** One recorded run of an agent, for external management clients. */
export async function getAgentRun(agentId: string, runId: string) {
  await requireAdmin();
  const [run] = await db()
    .select({
      id: runs.id,
      origin: runs.origin,
      channel: runs.channel,
      status: runs.status,
      input: runs.input,
      result: runs.result,
      configurationId: runs.configurationId,
      deferReason: runs.deferReason,
      createdAt: runs.createdAt,
      finishedAt: runs.finishedAt,
      expiresAt: runs.expiresAt,
    })
    .from(runs)
    .where(and(eq(runs.agentId, agentId), eq(runs.id, runId), ne(runs.origin, 'admin_chat')));
  return run ?? null;
}

/**
 * A run that failed in the last day and that History lists. A failed run with a defer
 * reason was postponed, not broken, and History leaves out admin chat and replays.
 */
export const recentFailure = (since: Date) =>
  sql`${runs.status} in ('failed', 'interrupted') and ${runs.deferReason} is null and ${runs.origin} not in ('admin_chat', 'replay') and ${runs.createdAt} > ${since.toISOString()}`;

/** What an agent did before it had one ongoing log, newest first. The focused run comes first. */
export async function listAgentRuns(id: string, focusRunId?: string) {
  await requireAdmin();
  const activeCrawl = inArray(webCrawls.status, ACTIVE_CRAWL_STATES);
  // Keep a newly finished crawl visible long enough for an operator to inspect its outcome.
  const recentCrawl = db()
    .select({ runId: webCrawls.runId })
    .from(webCrawls)
    .where(
      and(
        eq(webCrawls.agentId, id),
        or(activeCrawl, gt(webCrawls.finishedAt, sql`now() - interval '10 minutes'`)),
      ),
    )
    .orderBy(desc(activeCrawl), desc(webCrawls.finishedAt))
    .limit(1);
  const history = await db()
    .select({
      run: runs,
      personId: personIdentities.personId,
      dmThreadId: sql<string | null>`CASE WHEN ${runs.channel} = 'x_dm' THEN (
        SELECT message.thread_id FROM x_dm_messages message
        JOIN x_reply_credentials account
          ON account.agent_id = message.agent_id AND account.user_id = message.account_id
        WHERE message.id = ${runs.id} AND message.agent_id = ${runs.agentId}
      ) END`,
      sourceTitle: runMemoryEvidence.title,
      sourceHref: runMemoryEvidence.href,
      sourceLinkLabel: runMemoryEvidence.linkLabel,
      authorHandle: runMemoryEvidence.author,
      sourceProvider: sourceEvents.provider,
      sourceProviderId: sourceEvents.providerEventId,
      replyRestriction: sql<
        string | null
      >`CASE WHEN ${sourceEvents.payload}->>'kind' = 'own-post-reply'
        THEN ${sourceEvents.payload}->>'replyRestriction' END`,
    })
    .from(runs)
    .leftJoin(
      runMemoryEvidence,
      and(eq(runMemoryEvidence.runId, runs.id), eq(runMemoryEvidence.agentId, runs.agentId)),
    )
    .leftJoin(
      sourceEvents,
      and(eq(sourceEvents.runId, runs.id), eq(sourceEvents.agentId, runs.agentId)),
    )
    .leftJoin(personIdentities, eq(personIdentities.id, runMemoryEvidence.personIdentityId))
    .where(and(eq(runs.agentId, id), ne(runs.origin, 'replay'), ne(runs.origin, 'admin_chat')))
    .orderBy(
      ...(focusRunId ? [desc(sql`${runs.id} = ${focusRunId}::uuid`)] : []),
      desc(sql`coalesce(${runs.id} = (${recentCrawl}), false)`),
      desc(runs.createdAt),
    )
    .limit(50);
  const jobIds = history.map(({ run }) => run.jobId).filter((jobId): jobId is string => !!jobId);
  const linkedJobs = jobIds.length
    ? await db().select().from(jobs).where(inArray(jobs.id, jobIds))
    : [];
  const jobsById = new Map(linkedJobs.map((job) => [job.id, job]));
  return history.map(
    ({
      run,
      personId,
      dmThreadId,
      sourceTitle,
      sourceHref,
      sourceLinkLabel,
      authorHandle,
      sourceProvider,
      sourceProviderId,
      replyRestriction,
    }) => {
      const deferred = Boolean(run.deferReason) && run.status === 'failed';
      return {
        ...run,
        personId,
        replyRestriction,
        sourceTitle: runTitle(
          sourceTitle || (run.channel === 'x_dm' ? 'Private message' : run.input),
        ),
        authorHandle,
        sourceHref: dmThreadId
          ? agentLinks.dms(id, { thread: dmThreadId })
          : sourceHref?.endsWith(`#run-${run.id}`)
            ? null
            : sourceHref,
        sourceLinkLabel: dmThreadId ? 'View X DM thread' : sourceLinkLabel,
        externalSourceHref: channelItemHref(sourceProvider, sourceProviderId),
        channelName: channelForRun(run)?.label ?? run.channel ?? 'Try-out',
        preferDraftAnswer: channelForRun(run)?.id === 'email',
        interrupted: run.status === 'interrupted',
        displayStatus: deferred ? ('deferred' as const) : run.status,
        job: run.jobId ? (jobsById.get(run.jobId) ?? null) : null,
      };
    },
  );
}
export type AgentRunView = Awaited<ReturnType<typeof listAgentRuns>>[number];
