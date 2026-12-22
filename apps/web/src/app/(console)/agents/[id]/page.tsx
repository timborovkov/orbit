import { Suspense } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentWorkspaceHeader } from '@/app/agent-workspace-header';
import { AgentWorkspaceTabs } from '@/app/agent-workspace-tabs';
import { BrowserSettings } from '@/app/browser-settings';
import { BrowserTab } from '@/app/browser-tab';
import { DraftPendingNotice } from '@/app/draft-pending-notice';
import { LoadingStatus } from '@/app/loading-status';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { DmInbox } from '@/app/x-dm-inbox';
import { XReplyReviewTab } from '@/app/x-reply-review';
import { requireAdmin } from '@/lib/auth';
import {
  canAcceptBackgroundWork,
  canEnqueueSimulation,
  type LifecycleState,
} from '@/lib/lifecycle';
import { ACTIVE_CRAWL_STATES, type CrawlStatus } from '@/lib/research';
import { listActivityEventsForAgent } from '@/lib/server/activity-queries';
import { getEmailInbox } from '@/lib/server/email-queries';
import { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';
import { getModelEditorOptions } from '@/lib/server/model-catalog';
import { getWebResearchAccess, getWebResearchActivity } from '@/lib/server/research-queries';
import { getRoutineBoard, type RoutineBoard } from '@/lib/server/routine-board';
import { getMissionView, listTries } from '@/lib/server/session-queries';
import { listSkillSummaries } from '@/lib/server/skills-queries';
import { getAgentWorkspace, getInboxPresence } from '@/lib/server/workspace-queries';
import { getDmInbox } from '@/lib/server/x-dm';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';

interface WorkspaceSearch {
  run?: string;
  emailThread?: string;
  emailMessage?: string;
  emailPage?: string;
  messagePage?: string;
  followingPage?: string;
  memoryPage?: string;
  /** Shows the log before this entry. */
  logBefore?: string;
  xConnection?: string;
  dmThread?: string;
  dmIntent?: string;
  dmPage?: string;
  dmMessagePage?: string;
  replyPage?: string;
  replyHistory?: string;
  replyExample?: string;
}

function loadedRecords(search: WorkspaceSearch) {
  const focusRunId = z.uuid().safeParse(search.run).data;
  const selectedThread = z.uuid().safeParse(search.emailThread).data;
  const pageNumber = z.coerce.number().int().min(1).max(100_000);
  return {
    logBefore: z.coerce.number().int().positive().safeParse(search.logBefore).data,
    focusRunId,
    selectedThread,
    memoryPage: pageNumber.safeParse(search.memoryPage).data ?? 1,
    focusMessageId: z.uuid().safeParse(search.emailMessage).data,
    emailPage: pageNumber.safeParse(search.emailPage).data ?? 1,
    messagePage: pageNumber.safeParse(search.messagePage).data ?? 1,
    followingPage: pageNumber.safeParse(search.followingPage).data ?? 1,
    dmPage: pageNumber.safeParse(search.dmPage).data ?? 1,
    dmMessagePage: pageNumber.safeParse(search.dmMessagePage).data ?? 1,
  };
}

/** When the page should look again: soon while something runs, else at the next known time. */
function workspaceRefresh({
  hasActiveWork,
  board: { mission, schedules, delayed },
  lifecycle,
  now,
}: {
  hasActiveWork: boolean;
  board: RoutineBoard;
  lifecycle: LifecycleState;
  now: Date;
}) {
  if (hasActiveWork) return { active: true };
  // Nothing happens to a paused agent by itself.
  if (!canAcceptBackgroundWork(lifecycle)) return { active: false };
  const times = [
    mission?.wakeAt,
    ...schedules.map(({ nextAt }) => nextAt),
    ...delayed.map(({ at }) => at),
  ].flatMap((at) => at?.getTime() ?? []);
  if (mission?.status === 'awake' || times.some((at) => at <= now.getTime()))
    return { active: true, intervalMs: 5000 };
  return { active: false, refreshAt: times.length ? new Date(Math.min(...times)) : null };
}

export const dynamic = 'force-dynamic';
export default async function AgentWorkspace({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<WorkspaceSearch>;
}) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const search = await searchParams;
  const {
    logBefore,
    focusRunId,
    selectedThread,
    focusMessageId,
    emailPage,
    messagePage,
    memoryPage,
    dmPage,
    dmMessagePage,
    followingPage,
  } = loadedRecords(search);
  const workspace = await getAgentWorkspace(id, focusRunId);
  if (!workspace) notFound();
  const {
    agent,
    versions,
    hasAgentCredential,
    keySource,
    history,
    current,
    reviews,
    globalPaused,
    consents,
    usage,
    skillIds,
    mcpSelections,
  } = workspace;
  const now = new Date();
  const [
    knowledgeDocuments,
    sharedLibraries,
    { items: librarySkills },
    { items: libraryMcp },
    inbox,
    missionLog,
    activityEvents,
    xReplyConnection,
    memory,
    webResearch,
    webResearchAccess,
    recipientSettings,
    modelOptions,
    dmInbox,
    inboxPresence,
    board,
    tries,
  ] = await Promise.all([
    listKnowledgeDocuments(id),
    listGrantedKnowledgeLibraries(id),
    listSkillSummaries(),
    listMcpConnections(),
    getEmailInbox(id, selectedThread, emailPage, messagePage, focusMessageId),
    getMissionView(id, { before: logBefore }),
    listActivityEventsForAgent(id),
    getXReplyConnection(
      id,
      z.enum(['connected', 'cancelled', 'failed']).safeParse(search.xConnection).data,
    ),
    listAgentMemories(id, memoryPage),
    getWebResearchActivity(
      id,
      history.map(({ id: runId }) => runId),
    ),
    getWebResearchAccess(id),
    getIntroductionRecipientSettings(id),
    getModelEditorOptions(),
    getDmInbox(
      id,
      z.uuid().safeParse(search.dmThread).data,
      dmPage,
      dmMessagePage,
      z.uuid().safeParse(search.dmIntent).data,
    ),
    getInboxPresence(id),
    getRoutineBoard(id, now),
    listTries(id),
  ]);
  const lifecycle = agent.lifecycle;
  const canSimulate = canEnqueueSimulation(lifecycle);
  const today = now.toISOString().slice(0, 10);
  const activeCrawlStates = new Set<CrawlStatus>(ACTIVE_CRAWL_STATES);
  const activeCrawls = webResearch.crawls.some((crawl) => activeCrawlStates.has(crawl.status));
  const hasPendingRuns = history.some(
    (run) =>
      run.displayStatus === 'queued' ||
      run.displayStatus === 'running' ||
      run.displayStatus === 'awaiting_approval',
  );
  const hasPendingKnowledge =
    knowledgeDocuments.some((doc) => doc.status === 'pending' || doc.status === 'processing') ||
    sharedLibraries.some((library) => library.pendingCount > 0);
  const hasActiveWork = hasPendingRuns || hasPendingKnowledge || activeCrawls || inbox.pending;
  const knowledgeDocumentCount =
    knowledgeDocuments.length +
    sharedLibraries.reduce((sum, library) => sum + library.documentCount, 0);

  const runningVersion = versions.find((v) => v.id === agent.pinnedConfigurationId)?.version;

  return (
    <div className="agent-shell">
      <main className="workspace-main" id="main" tabIndex={-1}>
        <AgentWorkspaceHeader
          id={id}
          name={agent.name}
          pictureKey={agent.pictureKey}
          role={current.config.role}
          lifecycle={lifecycle}
          version={current.version}
          runningVersion={runningVersion}
        />
        <PendingRunRefresh {...workspaceRefresh({ hasActiveWork, board, lifecycle, now })} />
        <DraftPendingNotice
          agentId={id}
          held={agent.draftHold}
          draftVersion={current.version}
          runningVersion={runningVersion}
        />
        <Suspense
          fallback={
            <div className="workspace-tab-panel">
              <LoadingStatus>Loading agent workspace…</LoadingStatus>
            </div>
          }
        >
          <AgentWorkspaceTabs
            id={id}
            recipientSettings={recipientSettings}
            agent={agent}
            current={current}
            modelOptions={modelOptions}
            versions={versions}
            history={history}
            tries={tries}
            reviews={reviews}
            usage={usage}
            skillIds={skillIds}
            mcpSelections={mcpSelections}
            consents={consents}
            hasAgentCredential={hasAgentCredential}
            keySource={keySource}
            tregKeySource={workspace.tregKeySource}
            tregActivity={workspace.tregActivity}
            tregGrants={workspace.tregGrants}
            canSimulate={canSimulate}
            lifecycle={lifecycle}
            globalPaused={globalPaused}
            knowledgeDocuments={knowledgeDocuments}
            sharedLibraries={sharedLibraries}
            librarySkills={librarySkills}
            libraryMcp={libraryMcp}
            inboxPresence={inboxPresence}
            recentFailures={workspace.recentFailures}
            liveBlocker={workspace.liveBlocker}
            dmInbox={
              <DmInbox
                agentId={id}
                inbox={dmInbox}
                username={xReplyConnection.connection?.username}
                canApprove={lifecycle === 'live' && !globalPaused}
                page={dmInbox.threadPage}
                messagesPage={dmInbox.messagePage}
              />
            }
            replyReview={
              <XReplyReviewTab
                agentId={id}
                enabled={agent.manualXReplyReview}
                page={search.replyPage}
                history={search.replyHistory}
                example={search.replyExample}
              />
            }
            browser={
              <Suspense fallback={<LoadingStatus>Loading browser…</LoadingStatus>}>
                <BrowserTab agentId={id} />
              </Suspense>
            }
            browserSettings={
              <Suspense fallback={<LoadingStatus>Loading browser settings…</LoadingStatus>}>
                <BrowserSettings agentId={id} />
              </Suspense>
            }
            inbox={inbox}
            missionLog={missionLog}
            logBefore={logBefore}
            workspaceApprovalTools={workspace.workspaceApprovalTools}
            activityEvents={activityEvents}
            xAccount={xReplyConnection}
            board={board}
            memory={memory}
            followingPage={followingPage}
            memoryPage={memoryPage}
            emailPage={emailPage}
            today={today}
            focusRunId={focusRunId}
            webResearch={webResearch}
            webResearchAccess={webResearchAccess}
            knowledgeDocumentCount={knowledgeDocumentCount}
            renderedAt={now.toISOString()}
          />
        </Suspense>
      </main>
    </div>
  );
}
