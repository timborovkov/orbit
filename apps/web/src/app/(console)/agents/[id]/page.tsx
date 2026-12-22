import { Suspense } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentOnboarding } from '@/app/agent-onboarding';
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
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { ACTIVE_CRAWL_STATES, type CrawlStatus } from '@/lib/research';
import { followUpWorkspaceRefresh } from '@/lib/runtime/follow-ups/refresh';
import { openRouterConnectionLabel } from '@/lib/runtime/openrouter-key';
import { getEmailInbox } from '@/lib/server/email-queries';
import { listActivityEventsForAgent, listFollowUpsForAgent } from '@/lib/server/follow-up-queries';
import { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';
import { getModelEditorOptions } from '@/lib/server/model-catalog';
import { getWebResearchAccess, getWebResearchActivity } from '@/lib/server/research-queries';
import { listSkillSummaries } from '@/lib/server/skills-queries';
import {
  getAgentOnboarding,
  getAgentWorkspace,
  getInboxPresence,
} from '@/lib/server/workspace-queries';
import { getDmInbox } from '@/lib/server/x-dm';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';

interface WorkspaceSearch {
  onboarding?: string;
  run?: string;
  emailThread?: string;
  emailMessage?: string;
  emailPage?: string;
  messagePage?: string;
  followingPage?: string;
  memoryPage?: string;
  xConnection?: string;
  dmThread?: string;
  dmIntent?: string;
  dmPage?: string;
  dmMessagePage?: string;
  replyPage?: string;
  replyHistory?: string;
  replyExample?: string;
}

function workspaceLocation(search: WorkspaceSearch) {
  const focusRunId = z.uuid().safeParse(search.run).data;
  const selectedThread = z.uuid().safeParse(search.emailThread).data;
  const pageNumber = z.coerce.number().int().min(1).max(100_000);
  return {
    focusRunId,
    selectedThread,
    memoryPage: pageNumber.safeParse(search.memoryPage).data ?? 1,
    focusMessageId: z.uuid().safeParse(search.emailMessage).data,
    emailPage: pageNumber.safeParse(search.emailPage).data ?? 1,
    messagePage: pageNumber.safeParse(search.messagePage).data ?? 1,
  };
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
  const step = z.enum(['model', 'inbox', 'finish']).safeParse(search.onboarding);
  if (step.success) {
    const details = await getAgentOnboarding(id);
    if (!details) notFound();
    return <AgentOnboarding agentId={id} step={step.data} {...details} />;
  }
  const { focusRunId, selectedThread, focusMessageId, emailPage, messagePage, memoryPage } =
    workspaceLocation(search);
  const page = z.coerce.number().int().min(1).max(100000);
  const dmPage = page.safeParse(search.dmPage).data ?? 1;
  const dmMessagePage = page.safeParse(search.dmMessagePage).data ?? 1;
  const workspace = await getAgentWorkspace(id, focusRunId);
  if (!workspace) notFound();
  const {
    agent,
    versions,
    hasAgentCredential,
    keySource,
    history,
    latestPlaygroundRun,
    current,
    reviews,
    globalPaused,
    consents,
    usage,
    skillIds,
    mcpSelections,
  } = workspace;
  const [
    knowledgeDocuments,
    sharedLibraries,
    { items: librarySkills },
    { items: libraryMcp },
    inbox,
    followUps,
    activityEvents,
    xReplyConnection,
    memory,
    webResearch,
    webResearchAccess,
    recipientSettings,
    modelOptions,
    dmInbox,
    inboxPresence,
  ] = await Promise.all([
    listKnowledgeDocuments(id),
    listGrantedKnowledgeLibraries(id),
    listSkillSummaries(),
    listMcpConnections(),
    getEmailInbox(id, selectedThread, emailPage, messagePage, focusMessageId),
    listFollowUpsForAgent(id),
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
  ]);
  const lifecycle = agent.lifecycle;
  const canSimulate = canEnqueueSimulation(lifecycle);
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const followUpRefresh = followUpWorkspaceRefresh({
    now,
    scheduled: followUps
      .filter((item) => item.status === 'scheduled')
      .map((item) => ({
        dueAt: item.dueAt,
        jobStatus: item.jobStatus,
        waitForReply: item.waitForEvent === 'reply',
      })),
  });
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
          keyLabel={openRouterConnectionLabel(keySource)}
        />
        <PendingRunRefresh
          active={hasActiveWork || followUpRefresh.pollFrequently}
          refreshAt={followUpRefresh.refreshAt}
          intervalMs={hasActiveWork ? undefined : followUpRefresh.intervalMs}
        />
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
            latestPlaygroundRun={latestPlaygroundRun}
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
            followUps={followUps}
            activityEvents={activityEvents}
            xAccount={xReplyConnection}
            memory={memory}
            followingPage={page.safeParse(search.followingPage).data ?? 1}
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
