import { Suspense } from 'react';

import { saveConfiguration } from '@/actions/workspace';
import { AccessWorkbench } from '@/app/access-workbench';
import { AgentSetupGuide } from '@/app/agent-setup-guide';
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
import { channelForRun, channelGrantOptions } from '@/lib/runtime/channels/registry';
import { isCommitmentTool } from '@/lib/runtime/follow-ups/types';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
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
  emailPage: number;
  today: string;
  focusRunId?: string;
  webResearch: Awaited<ReturnType<typeof getWebResearchActivity>>;
  webResearchAccess: Awaited<ReturnType<typeof getWebResearchAccess>>;
  knowledgeDocumentCount: number;
  renderedAt: string;
}) {
  const latestChannelRun = history.find((run) => channelForRun(run));
  const approvalSettings = current.approvalSettings ?? agent;
  const versionFor = (configurationId: string) =>
    versions.find((version) => version.id === configurationId)?.version ?? '—';
  const enabledTools = new Set(agent.enabledTools);

  return (
    <WorkspaceTabs
      key={id}
      items={[
        {
          id: 'configure',
          group: 'Setup',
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
        {
          id: 'playground',
          group: 'Setup',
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
          id: 'access',
          group: 'Setup',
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
        routinesTab(
          id,
          current,
          xAccount,
          Boolean(inbox.mailbox?.enabled),
          approvalSettings.approvalTools,
        ),
        {
          id: 'setup',
          group: 'Setup',
          label: 'Setup guide',
          content: (
            <AgentSetupGuide
              agentId={id}
              agentName={agent.name}
              keySource={keySource}
              emailConfigured={inbox.configured}
              mailbox={inbox.mailbox}
              queryCount={configuredXQueries(current.config).length}
              pollingPaused={current.config.xDiscoveryPaused}
              lifecycle={lifecycle}
              globalPaused={globalPaused}
              latestRun={
                latestChannelRun && {
                  id: latestChannelRun.id,
                  title: latestChannelRun.sourceTitle,
                  status: latestChannelRun.displayStatus,
                }
              }
            />
          ),
        },
        {
          id: 'knowledge',
          group: 'Resources',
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
          group: 'Resources',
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
          id: 'x-dms',
          group: 'Operations',
          label: 'X DMs',
          content: dmInbox,
        },
        {
          id: 'email',
          group: 'Operations',
          label: 'Email',
          content: (
            <EmailInbox
              agentId={id}
              inbox={inbox}
              page={emailPage}
              messagePage={inbox.messagePage}
            />
          ),
        },
        followingTab(id, followingPage, xAccount, current),
        {
          id: 'follow-ups',
          group: 'Operations',
          label: 'Follow-ups',
          count: followUps.length,
          content: <FollowUpsWorkbench agentId={id} items={followUps} />,
        },
        historyTab({ id, history, versions, activityEvents, webResearch, focusRunId, renderedAt }),
        {
          id: 'approvals',
          group: 'Operations',
          label: 'Approvals',
          count: reviews.filter((review) => review.status === 'pending').length,
          content: (
            <ProposalReview
              agentId={id}
              reviews={reviews}
              lifecycle={lifecycle}
              globalPaused={globalPaused}
            />
          ),
        },
      ]}
    />
  );
}

function followingTab(
  id: string,
  followingPage: number,
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>,
  current: Workspace['current'],
) {
  return {
    id: 'following',
    group: 'Operations' as const,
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
    group: 'Setup' as const,
    label: 'Routines',
    content: (
      <RoutinesWorkbench
        agentId={agentId}
        version={current.version}
        config={current.config}
        xAccount={xAccount}
        emailEnabled={emailEnabled}
        approvalTools={approvalTools}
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
    group: 'Operations' as const,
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
