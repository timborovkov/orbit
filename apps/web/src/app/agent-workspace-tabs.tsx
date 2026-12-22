import { Suspense } from 'react';

import { AccessWorkbench } from '@/app/access-workbench';
import { AgentBrief } from '@/app/agent-brief';
import { AgentOverview } from '@/app/agent-overview';
import { agentRoutines, type AgentRoutinesInput } from '@/app/agent-routines';
import { AgentSetupPanel, AgentSetupStrip } from '@/app/agent-setup-panel';
import type { BudgetUsageView } from '@/app/budget-settings';
import { EmailChannel } from '@/app/email-channel';
import { EmailInbox } from '@/app/email-inbox';
import { HistoryWorkbench } from '@/app/history-workbench';
import { KnowledgeWorkbench } from '@/app/knowledge-workbench';
import { LoadingStatus } from '@/app/loading-status';
import { MemoryWorkbench } from '@/app/memory-workbench';
import { MissionLog } from '@/app/mission-log';
import type { ModelEditorOptions } from '@/app/model-profiles-editor';
import { Clock } from '@/app/moment';
import { PlaygroundPanel } from '@/app/playground-panel';
import { ProposalReview } from '@/app/proposal-review';
import { PublicationActivity } from '@/app/publication-activity';
import { RoutineWorkbench } from '@/app/routine-workbench';
import { SchedulesWorkbench } from '@/app/schedules-workbench';
import { WorkspaceTabs } from '@/app/workspace-tabs';
import { XChannel } from '@/app/x-channel';
import { FollowingList } from '@/app/x-following';
import { type AgentSetup, agentSetup } from '@/lib/agent-setup';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import type { LifecycleState } from '@/lib/lifecycle';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { channelGrantOptions } from '@/lib/runtime/channels/registry';
import { discoverySettings } from '@/lib/runtime/config';
import { modelProfiles } from '@/lib/runtime/model-profiles';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { configuredRoutine, EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { listActivityEventsForAgent } from '@/lib/server/activity-queries';
import type { getEmailInbox } from '@/lib/server/email-queries';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import type { listMcpConnections } from '@/lib/server/mcp-queries';
import type { listAgentMemories } from '@/lib/server/memory-queries';
import type { MissionLogPage } from '@/lib/server/mission-log';
import type { getWebResearchAccess, getWebResearchActivity } from '@/lib/server/research-queries';
import type { RoutineBoard } from '@/lib/server/routine-board';
import type { listSkillSummaries } from '@/lib/server/skills-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { storageConfigured } from '@/lib/storage/objects';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

interface AgentWorkspaceTabsInput {
  id: string;
  agent: Workspace['agent'];
  current: Workspace['current'];
  modelOptions: ModelEditorOptions;
  versions: Workspace['versions'];
  history: Workspace['history'];
  latestPlaygroundRun: Workspace['latestPlaygroundRun'];
  reviews: Workspace['reviews'];
  usage: BudgetUsageView;
  skillIds: Workspace['skillIds'];
  mcpSelections: Workspace['mcpSelections'];
  consents: Workspace['consents'];
  recipientSettings: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
  hasAgentCredential: boolean;
  keySource: OpenRouterKeySource;
  tregActivity: Workspace['tregActivity'];
  tregGrants: Workspace['tregGrants'];
  tregKeySource: Workspace['tregKeySource'];
  canSimulate: boolean;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  knowledgeDocuments: Awaited<ReturnType<typeof listKnowledgeDocuments>>;
  sharedLibraries: Awaited<ReturnType<typeof listGrantedKnowledgeLibraries>>;
  librarySkills: Awaited<ReturnType<typeof listSkillSummaries>>['items'];
  libraryMcp: Awaited<ReturnType<typeof listMcpConnections>>['items'];
  inbox: Awaited<ReturnType<typeof getEmailInbox>>;
  missionLog: MissionLogPage | null;
  workspaceApprovalTools: string[];
  activityEvents: Awaited<ReturnType<typeof listActivityEventsForAgent>>;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  board: RoutineBoard;
  memory: Awaited<ReturnType<typeof listAgentMemories>>;
  followingPage: number;
  memoryPage: number;
  dmInbox: React.ReactNode;
  /** Whether each channel holds anything to review on any page. */
  inboxPresence: { email: boolean; dms: boolean; replyReviews: boolean };
  recentFailures: number;
  liveBlocker: string | null;
  replyReview: React.ReactNode;
  browser: React.ReactNode;
  browserSettings: React.ReactNode;
  emailPage: number;
  today: string;
  focusRunId?: string;
  webResearch: Awaited<ReturnType<typeof getWebResearchActivity>>;
  webResearchAccess: Awaited<ReturnType<typeof getWebResearchAccess>>;
  knowledgeDocumentCount: number;
  renderedAt: string;
}

export function AgentWorkspaceTabs({
  id,
  agent,
  current,
  modelOptions,
  versions,
  history,
  latestPlaygroundRun,
  reviews,
  usage,
  skillIds,
  mcpSelections,
  consents,
  recipientSettings,
  hasAgentCredential,
  keySource,
  tregGrants,
  tregActivity,
  tregKeySource,
  canSimulate,
  lifecycle,
  globalPaused,
  knowledgeDocuments,
  sharedLibraries,
  librarySkills,
  libraryMcp,
  inbox,
  missionLog,
  workspaceApprovalTools,
  activityEvents,
  xAccount,
  board,
  memory,
  followingPage,
  memoryPage,
  dmInbox,
  inboxPresence,
  recentFailures,
  liveBlocker,
  replyReview,
  browser,
  browserSettings,
  emailPage,
  today,
  focusRunId,
  webResearch,
  webResearchAccess,
  knowledgeDocumentCount,
  renderedAt,
}: AgentWorkspaceTabsInput) {
  const approvalSettings = current.approvalSettings ?? agent;
  const enabledTools = new Set(agent.enabledTools);
  const pendingApprovals = reviews.filter((review) => review.status === 'pending').length;

  const mailboxEnabled = Boolean(inbox.mailbox?.enabled);
  const setup = agentSetup({
    hasModelKey: keySource !== 'none',
    mission: current.config.mission,
    instructions: current.config.instructions,
    hasChannel:
      mailboxEnabled ||
      Boolean(xAccount.connection && !xAccount.connection.revokedAt) ||
      (!discoverySettings(current.config).paused &&
        configuredXQueries(current.config).length > 0) ||
      enabledTools.has('browser.task'),
    liveBlocker,
    lifecycle,
  });
  // Once live, whatever is missing shows under Needs you instead.
  const settingUp = !setup.ready && lifecycle !== 'live';

  const emailAddress = inbox.mailbox?.enabled ? inbox.mailbox.address : undefined;
  const routineInput = {
    lifecycle,
    config: current.config,
    xAccount,
    emailAddress,
    approvalTools: approvalSettings.approvalTools,
    workspaceApprovalTools,
    enabledTools: agent.enabledTools,
    board,
  };
  const routines = agentRoutines(routineInput);

  return (
    <Clock now={renderedAt}>
      <WorkspaceTabs
        key={id}
        notice={settingUp && <AgentSetupStrip agentId={id} setup={setup} />}
        items={[
          overviewTab({
            id,
            setup: settingUp ? setup : undefined,
            liveBlocker,
            recentFailures,
            agent,
            current,
            versions,
            history,
            pendingApprovals,
            usage,
            keySource,
            xAccount,
            routines,
            board,
            inbox,
            lifecycle,
            globalPaused,
            knowledgeDocuments,
            renderedAt,
          }),
          routinesTab({ id, agent, current, reviews, routines, input: routineInput, renderedAt }),
          {
            id: 'schedules',
            area: 'Routines',
            label: 'Schedules',
            count: board.schedules.length,
            content: (
              <SchedulesWorkbench
                agentId={id}
                agentName={agent.name}
                timeZone={agentTimeZone(current.config)}
                schedules={board.schedules}
                lifecycle={lifecycle}
              />
            ),
          },
          {
            id: 'approvals',
            area: 'Inbox',
            attention: true,
            label: 'Approvals',
            count: pendingApprovals,
            content: (
              <ProposalReview
                agentId={id}
                reviews={reviews}
                lifecycle={lifecycle}
                globalPaused={globalPaused}
              />
            ),
          },
          ...channelTabs({
            id,
            manualXReplyReview: agent.manualXReplyReview,
            dmEnabled: Boolean(xAccount.connection?.dmEnabledAt),
            inbox,
            inboxPresence,
            emailPage,
            replyReview,
            dmInbox,
          }),
          {
            id: 'log',
            area: 'Activity',
            label: 'What it did',
            content: <MissionLog agentId={id} agentName={agent.name} log={missionLog} />,
          },
          historyTab({
            id,
            history,
            versions,
            activityEvents,
            webResearch,
            focusRunId,
            renderedAt,
          }),
          followingTab(id, followingPage, xAccount, current),
          { id: 'browser', area: 'Activity', label: 'Browser', content: browser },
          {
            id: 'configure',
            area: 'Brief',
            label: 'Brief',
            content: (
              <AgentBrief
                id={id}
                name={agent.name}
                pictureKey={agent.pictureKey}
                configurationId={current.id}
                version={current.version}
                config={current.config}
                storageReady={storageConfigured()}
              />
            ),
          },
          ...channelPages({
            id,
            agentName: agent.name,
            routines,
            inbox,
            xAccount,
            browserSettings,
          }),
          ...knowledgePages({
            id,
            agent,
            knowledgeDocuments,
            knowledgeDocumentCount,
            sharedLibraries,
            memory,
            memoryPage,
            today,
          }),
          playgroundTab({
            id,
            agent,
            canSimulate,
            lifecycle,
            versions,
            current,
            history,
            latestPlaygroundRun,
          }),
          {
            id: 'access',
            area: 'Settings',
            ownNavigation: true,
            label: 'Settings',
            content: (
              <Suspense fallback={<LoadingStatus>Loading settings…</LoadingStatus>}>
                <AccessWorkbench
                  agentId={id}
                  agentName={agent.name}
                  lifecycle={lifecycle}
                  budgets={agent.budgets}
                  usage={usage}
                  configurationVersion={current.version}
                  approvalTools={approvalSettings.approvalTools}
                  approvalExpiresAfterHours={approvalSettings.approvalExpiresAfterHours}
                  approvalOnReject={approvalSettings.approvalOnReject}
                  approvalSpendCents={approvalSettings.approvalSpendCents}
                  models={modelProfiles(current.config)}
                  modelOptions={modelOptions}
                  configurationId={current.id}
                  channelActions={channelGrantOptions()}
                  consentRequiredTools={agent.consentRequiredTools}
                  enabledTools={agent.enabledTools}
                  consents={consents}
                  recipientSettings={recipientSettings}
                  hasAgentCredential={hasAgentCredential}
                  keySource={keySource}
                  tregKeySource={tregKeySource}
                  tregGrants={tregGrants}
                  tregActivity={tregActivity}
                  tregCaps={{ day: agent.tregDailyCents, month: agent.tregMonthlyCents }}
                  toolExceptions={agent.toolExceptions}
                  toolAccessRevision={agent.toolAccessRevision}
                  skills={librarySkills}
                  skillIds={skillIds}
                  mcpConnections={libraryMcp.map(
                    ({ id: connectionId, name, url, transport, toolAllowlist, updatedAt }) => ({
                      id: connectionId,
                      name,
                      url,
                      transport,
                      revision: updatedAt.toISOString(),
                      readOnlyTools:
                        toolAllowlist?.filter((tool) => tool.readOnly).map((tool) => tool.name) ??
                        [],
                    }),
                  )}
                  mcpSelections={mcpSelections}
                  research={webResearchAccess}
                />
              </Suspense>
            ),
          },
        ]}
      />
    </Clock>
  );
}

function routinesTab({
  id,
  agent,
  current,
  reviews,
  routines,
  input,
  renderedAt,
}: {
  id: string;
  agent: Workspace['agent'];
  current: Workspace['current'];
  reviews: Workspace['reviews'];
  routines: ReturnType<typeof agentRoutines>;
  input: AgentRoutinesInput;
  renderedAt: string;
}) {
  return {
    id: 'routines',
    area: 'Routines',
    label: 'Routines',
    content: (
      <RoutineWorkbench
        {...input}
        agentId={id}
        agentName={agent.name}
        version={current.version}
        routines={routines}
        renderedAt={renderedAt}
        drafts={reviews
          .filter(({ status }) => status === 'pending')
          .map(({ id: draftId, actionType, draft, followingAccount, createdAt }) => ({
            id: draftId,
            actionType,
            draft:
              draft ??
              (followingAccount &&
                `${actionType === 'x.follow' ? 'Follow' : 'Unfollow'} @${followingAccount}`),
            createdAt,
          }))}
      />
    ),
  };
}

function playgroundTab({
  id,
  agent,
  canSimulate,
  lifecycle,
  versions,
  current,
  history,
  latestPlaygroundRun,
}: {
  id: string;
  canSimulate: boolean;
  lifecycle: LifecycleState;
} & Pick<Workspace, 'agent' | 'versions' | 'current' | 'history' | 'latestPlaygroundRun'>) {
  return {
    id: 'playground',
    area: 'Try it out',
    label: 'Try it out',
    // The page header opens it, so it only joins the navigation while it is open.
    unlisted: true,
    content: (
      <PlaygroundPanel
        agentId={id}
        agentName={agent.name}
        canSimulate={canSimulate}
        lifecycle={lifecycle}
        versions={versions}
        currentConfigurationId={agent.pinnedConfigurationId ?? current.id}
        history={history}
        latestRun={latestPlaygroundRun}
        versionFor={(configurationId) =>
          versions.find((version) => version.id === configurationId)?.version ?? '—'
        }
      />
    ),
  };
}

function overviewTab({
  id,
  setup,
  liveBlocker,
  agent,
  current,
  versions,
  history,
  recentFailures,
  pendingApprovals,
  usage,
  keySource,
  xAccount,
  routines,
  board,
  inbox,
  lifecycle,
  globalPaused,
  knowledgeDocuments,
  renderedAt,
}: {
  id: string;
  /** Present until the agent is set up. */
  setup: AgentSetup | undefined;
  liveBlocker: string | null;
  agent: Workspace['agent'];
  current: Workspace['current'];
  versions: Workspace['versions'];
  history: Workspace['history'];
  recentFailures: number;
  pendingApprovals: number;
  usage: BudgetUsageView;
  keySource: OpenRouterKeySource;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  routines: ReturnType<typeof agentRoutines>;
  board: RoutineBoard;
  inbox: Awaited<ReturnType<typeof getEmailInbox>>;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  knowledgeDocuments: Awaited<ReturnType<typeof listKnowledgeDocuments>>;
  renderedAt: string;
}) {
  return {
    id: 'overview',
    area: 'Overview',
    label: 'Overview',
    unmountWhenHidden: true,
    content: (
      <AgentOverview
        id={id}
        name={agent.name}
        setup={
          setup && (
            <AgentSetupPanel
              agentId={id}
              agentName={agent.name}
              setup={setup}
              emailConfigured={inbox.configured}
              emailAddress={inbox.mailbox?.enabled ? inbox.mailbox.address : undefined}
              liveBlocker={liveBlocker}
            />
          )
        }
        lifecycle={lifecycle}
        globalPaused={globalPaused}
        version={current.version}
        runningVersion={
          versions.find((version) => version.id === agent.pinnedConfigurationId)?.version
        }
        history={history}
        recentFailures={recentFailures}
        pendingApprovals={pendingApprovals}
        usage={usage}
        budgets={agent.budgets}
        keySource={keySource}
        xAccount={xAccount}
        routines={routines}
        board={board}
        failedKnowledge={knowledgeDocuments.filter((doc) => doc.status === 'failed').length}
        renderedAt={renderedAt}
      />
    ),
  };
}

function channelPages({
  id,
  agentName,
  routines,
  inbox,
  xAccount,
  browserSettings,
}: {
  id: string;
  agentName: string;
  routines: ReturnType<typeof agentRoutines>;
  inbox: Awaited<ReturnType<typeof getEmailInbox>>;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  browserSettings: React.ReactNode;
}) {
  return [
    {
      id: 'email-channel',
      area: 'Channels',
      label: 'Email',
      content: (
        <EmailChannel
          agentId={id}
          agentName={agentName}
          mailbox={inbox.mailbox}
          configured={inbox.configured}
          routines={routines.filter(({ routine }) => routine.id === EMAIL_REPLY_ROUTINE)}
        />
      ),
    },
    {
      id: 'x-channel',
      area: 'Channels',
      label: 'X',
      content: (
        <XChannel
          agentId={id}
          agentName={agentName}
          xAccount={xAccount}
          routines={routines.filter(({ routine }) => routine.id !== EMAIL_REPLY_ROUTINE)}
        />
      ),
    },
    {
      id: 'browser-settings',
      area: 'Channels',
      label: 'Browser',
      content: <div className="channel-page">{browserSettings}</div>,
    },
  ];
}

function knowledgePages({
  id,
  agent,
  knowledgeDocuments,
  knowledgeDocumentCount,
  sharedLibraries,
  memory,
  memoryPage,
  today,
}: {
  id: string;
  agent: Workspace['agent'];
  knowledgeDocuments: Awaited<ReturnType<typeof listKnowledgeDocuments>>;
  knowledgeDocumentCount: number;
  sharedLibraries: Awaited<ReturnType<typeof listGrantedKnowledgeLibraries>>;
  memory: Awaited<ReturnType<typeof listAgentMemories>>;
  memoryPage: number;
  today: string;
}) {
  return [
    {
      id: 'knowledge',
      area: 'Knowledge',
      label: 'Knowledge',
      count: knowledgeDocumentCount,
      content: (
        <KnowledgeWorkbench
          agentId={id}
          documents={knowledgeDocuments}
          sharedLibraries={sharedLibraries}
          storageReady={storageConfigured()}
          searchEnabled={agent.enabledTools.includes(KNOWLEDGE_SEARCH_TOOL)}
        />
      ),
    },
    {
      id: 'memory',
      area: 'Knowledge',
      label: 'Memory',
      content: (
        <MemoryWorkbench
          agentId={id}
          rows={memory.rows}
          page={memoryPage}
          hasMore={memory.hasMore}
          today={today}
          retention={{
            factDays: agent.memoryFactRetentionDays,
            noteDays: agent.memoryNoteRetentionDays,
            outcomeDays: agent.memoryOutcomeRetentionDays,
            intervalDays: agent.memoryMaintenanceIntervalDays,
          }}
        />
      ),
    },
  ];
}

function followingTab(
  id: string,
  followingPage: number,
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>,
  current: Workspace['current'],
) {
  return {
    id: 'following',
    area: 'Activity',
    label: 'Following',
    content: (
      <FollowingList
        agentId={id}
        page={followingPage}
        username={xAccount.connection?.username}
        settings={
          xAccount.connection?.following ?? configuredRoutine(current.config, followingRoutine)
        }
      />
    ),
  };
}

function historyTab({
  id,
  history,
  versions,
  activityEvents,
  webResearch,
  focusRunId,
  renderedAt,
}: {
  id: string;
  history: Workspace['history'];
  versions: Workspace['versions'];
  activityEvents: Awaited<ReturnType<typeof listActivityEventsForAgent>>;
  webResearch: Awaited<ReturnType<typeof getWebResearchActivity>>;
  focusRunId?: string;
  renderedAt: string;
}) {
  return {
    id: 'history',
    area: 'Activity',
    label: 'History',
    count: history.length + activityEvents.length,
    content: (
      <HistoryWorkbench
        key={focusRunId ?? 'history'}
        agentId={id}
        history={history}
        versions={versions}
        activityEvents={activityEvents}
        webResearch={webResearch}
        focusRunId={focusRunId}
        renderedAt={renderedAt}
        publishingActivity={
          <Suspense key="publication-activity" fallback={null}>
            <PublicationActivity agentId={id} />
          </Suspense>
        }
      />
    ),
  };
}

/** Channel views leave the navigation while their channel is off and holds nothing to review. */
function channelTabs({
  id,
  manualXReplyReview,
  dmEnabled,
  inbox,
  inboxPresence,
  emailPage,
  replyReview,
  dmInbox,
}: {
  id: string;
  manualXReplyReview: boolean;
  dmEnabled: boolean;
  inbox: Awaited<ReturnType<typeof getEmailInbox>>;
  inboxPresence: { email: boolean; dms: boolean; replyReviews: boolean };
  emailPage: number;
  replyReview: React.ReactNode;
  dmInbox: React.ReactNode;
}) {
  return [
    {
      id: 'x-reply-review',
      area: 'Inbox',
      label: 'X Reply Review',
      unlisted: !manualXReplyReview && !inboxPresence.replyReviews,
      content: replyReview,
    },
    {
      id: 'email',
      area: 'Inbox',
      label: 'Email',
      unlisted: !inbox.mailbox?.enabled && !inboxPresence.email,
      content: (
        <EmailInbox agentId={id} inbox={inbox} page={emailPage} messagePage={inbox.messagePage} />
      ),
    },
    {
      id: 'x-dms',
      area: 'Inbox',
      label: 'X DMs',
      unlisted: !dmEnabled && !inboxPresence.dms,
      content: dmInbox,
    },
  ];
}
