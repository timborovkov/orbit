import { Suspense } from 'react';

import { saveConfiguration } from '@/actions/workspace';
import { AccessWorkbench } from '@/app/access-workbench';
import { AgentOverview } from '@/app/agent-overview';
import { AgentSettingsNav } from '@/app/agent-settings-nav';
import type { BudgetUsageView } from '@/app/budget-settings';
import { ConfigFields } from '@/app/config-fields';
import { EmailInbox } from '@/app/email-inbox';
import { FollowUpsWorkbench } from '@/app/follow-ups-workbench';
import { HistoryWorkbench } from '@/app/history-workbench';
import { KnowledgeWorkbench } from '@/app/knowledge-workbench';
import { LoadingStatus } from '@/app/loading-status';
import { MemoryWorkbench } from '@/app/memory-workbench';
import type { ModelEditorOptions } from '@/app/model-profiles-editor';
import { PlaygroundPanel } from '@/app/playground-panel';
import { ProfilePictureEditor } from '@/app/profile-picture-editor';
import { ProposalReview } from '@/app/proposal-review';
import { PublicationActivity } from '@/app/publication-activity';
import { RoutinesWorkbench } from '@/app/routines-workbench';
import { WorkspaceForm } from '@/app/workspace-form';
import { WorkspaceTabs } from '@/app/workspace-tabs';
import { FollowingList } from '@/app/x-following';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import type { LifecycleState } from '@/lib/lifecycle';
import { channelGrantOptions } from '@/lib/runtime/channels/registry';
import { isCommitmentTool } from '@/lib/runtime/follow-ups/types';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import type { getEmailInbox } from '@/lib/server/email-queries';
import type {
  listActivityEventsForAgent,
  listFollowUpsForAgent,
} from '@/lib/server/follow-up-queries';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import type { listMcpConnections } from '@/lib/server/mcp-queries';
import type { listAgentMemories } from '@/lib/server/memory-queries';
import type { getWebResearchAccess, getWebResearchActivity } from '@/lib/server/research-queries';
import type { listSkillSummaries } from '@/lib/server/skills-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { storageConfigured } from '@/lib/storage/objects';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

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
  followUps,
  activityEvents,
  xAccount,
  memory,
  followingPage,
  memoryPage,
  dmInbox,
  inboxPresence,
  recentFailures,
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
}: {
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
  followUps: Awaited<ReturnType<typeof listFollowUpsForAgent>>;
  activityEvents: Awaited<ReturnType<typeof listActivityEventsForAgent>>;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  memory: Awaited<ReturnType<typeof listAgentMemories>>;
  followingPage: number;
  memoryPage: number;
  dmInbox: React.ReactNode;
  /** Whether each channel holds anything to review on any page. */
  inboxPresence: { email: boolean; dms: boolean; replyReviews: boolean };
  recentFailures: number;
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
}) {
  const approvalSettings = current.approvalSettings ?? agent;
  const versionFor = (configurationId: string) =>
    versions.find((version) => version.id === configurationId)?.version ?? '—';
  const enabledTools = new Set(agent.enabledTools);
  const pendingApprovals = reviews.filter((review) => review.status === 'pending').length;

  return (
    <WorkspaceTabs
      key={id}
      items={[
        overviewTab({
          id,
          recentFailures,
          agent,
          current,
          versions,
          history,
          pendingApprovals,
          usage,
          keySource,
          xAccount,
          inbox,
          lifecycle,
          globalPaused,
          knowledgeDocuments,
          followUps,
          renderedAt,
        }),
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
          id: 'follow-ups',
          area: 'Inbox',
          label: 'Follow-ups',
          count: followUps.length,
          content: <FollowUpsWorkbench agentId={id} items={followUps} />,
        },
        historyTab({ id, history, versions, activityEvents, webResearch, focusRunId, renderedAt }),
        followingTab(id, followingPage, xAccount, current),
        { id: 'browser', area: 'Activity', label: 'Browser', content: browser },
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
          area: 'Memory',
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
        {
          id: 'playground',
          area: 'Playground',
          label: 'Playground',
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
              versionFor={versionFor}
            />
          ),
        },
        {
          id: 'configure',
          area: 'Settings',
          ownNavigation: true,
          label: 'Configuration',
          content: (
            <ConfigurationPanel
              id={id}
              current={current}
              agent={agent}
              modelOptions={modelOptions}
            />
          ),
        },
        routinesTab(
          id,
          current,
          xAccount,
          Boolean(inbox.mailbox?.enabled),
          approvalSettings.approvalTools,
        ),
        browserSettingsTab(browserSettings),
        {
          id: 'access',
          area: 'Settings',
          ownNavigation: true,
          label: 'Access',
          content: (
            <Suspense fallback={<LoadingStatus>Loading access…</LoadingStatus>}>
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
                xAccount={xAccount}
                enabledCommitmentTools={agent.enabledTools.filter(isCommitmentTool)}
                channelActions={channelGrantOptions().map((option) => ({
                  ...option,
                  enabled: enabledTools.has(option.type),
                }))}
                consentRequiredTools={agent.consentRequiredTools}
                enabledTools={agent.enabledTools}
                consents={consents}
                recipientSettings={recipientSettings}
                hasAgentCredential={hasAgentCredential}
                keySource={keySource}
                tregKeySource={tregKeySource}
                tregGrants={tregGrants}
                mailboxEnabled={Boolean(inbox.mailbox?.enabled)}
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
                      toolAllowlist?.filter((tool) => tool.readOnly).map((tool) => tool.name) ?? [],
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
  );
}

function overviewTab({
  id,
  agent,
  current,
  versions,
  history,
  recentFailures,
  pendingApprovals,
  usage,
  keySource,
  xAccount,
  inbox,
  lifecycle,
  globalPaused,
  knowledgeDocuments,
  followUps,
  renderedAt,
}: {
  id: string;
  agent: Workspace['agent'];
  current: Workspace['current'];
  versions: Workspace['versions'];
  history: Workspace['history'];
  recentFailures: number;
  pendingApprovals: number;
  usage: BudgetUsageView;
  keySource: OpenRouterKeySource;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  inbox: Awaited<ReturnType<typeof getEmailInbox>>;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  knowledgeDocuments: Awaited<ReturnType<typeof listKnowledgeDocuments>>;
  followUps: Awaited<ReturnType<typeof listFollowUpsForAgent>>;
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
        lifecycle={lifecycle}
        globalPaused={globalPaused}
        config={current.config}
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
        mailbox={inbox.mailbox}
        approvalTools={(current.approvalSettings ?? agent).approvalTools}
        failedKnowledge={knowledgeDocuments.filter((doc) => doc.status === 'failed').length}
        scheduledFollowUps={followUps.filter((item) => item.status === 'scheduled').length}
        renderedAt={renderedAt}
      />
    ),
  };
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
          xAccount.connection?.following ?? configuredRoutine(current.config, 'x.following')
        }
      />
    ),
  };
}

function routinesTab(
  agentId: string,
  current: Workspace['current'],
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>,
  emailEnabled: boolean,
  approvalTools: string[],
) {
  return {
    id: 'routines',
    area: 'Settings',
    ownNavigation: true,
    label: 'Routines',
    content: (
      <div className="access-editor">
        <AgentSettingsNav />
        <div className="access-fields-body">
          <RoutinesWorkbench
            agentId={agentId}
            version={current.version}
            config={current.config}
            xAccount={xAccount}
            emailEnabled={emailEnabled}
            approvalTools={approvalTools}
          />
        </div>
      </div>
    ),
  };
}

function browserSettingsTab(content: React.ReactNode) {
  return {
    id: 'browser-settings',
    area: 'Settings',
    ownNavigation: true,
    label: 'Browser settings',
    content: (
      <div className="access-editor">
        <AgentSettingsNav />
        <div className="access-fields-body">{content}</div>
      </div>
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

function ConfigurationPanel({
  id,
  current,
  agent,
  modelOptions,
}: {
  id: string;
  current: Workspace['current'];
  modelOptions: ModelEditorOptions;
  agent: Workspace['agent'];
}) {
  return (
    <section id="configuration" className="configuration-workbench">
      <WorkspaceForm
        revision={current.id}
        action={saveConfiguration}
        label="Save configuration"
        configurationDraft
        saveHint={`Saving creates version ${current.version + 1} for ${agent.name}.`}
        saveState
      >
        <input type="hidden" name="agentId" value={id} />
        <input type="hidden" name="version" value={current.version} />
        <ConfigFields
          config={current.config}
          modelOptions={modelOptions}
          prefix="agent"
          agentId={id}
          identityContent={
            <ProfilePictureEditor
              id={id}
              name={agent.name}
              pictureKey={agent.pictureKey}
              configured={storageConfigured()}
            />
          }
        />
      </WorkspaceForm>
    </section>
  );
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
