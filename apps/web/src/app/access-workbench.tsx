'use client';

import type { ReactNode } from 'react';

import { saveCommitmentGrant } from '@/actions/policy';
import { saveConfiguration } from '@/actions/workspace';
import { AccessPanel } from '@/app/access-panel';
import { AgentSettingsNav, useSettingsSection } from '@/app/agent-settings-nav';
import { settingsSections as sections } from '@/app/agent-settings-sections';
import { BudgetSettings, type BudgetUsageView } from '@/app/budget-settings';
import { LifecycleControls } from '@/app/lifecycle-controls';
import { type ModelEditorOptions, ModelProfilesEditor } from '@/app/model-profiles-editor';
import { ConsentSettings, ReviewSettings } from '@/app/policy-settings';
import { PriceBadge } from '@/app/price-badge';
import { ResearchAccess } from '@/app/research-access';
import { McpPicker, type McpPickerConnection, SkillPicker } from '@/app/resource-pickers';
import { SettingSwitch } from '@/app/setting-switch';
import { ToolExceptions } from '@/app/tool-exceptions';
import { ToolPriceList } from '@/app/tool-price-list';
import { TregAccess } from '@/app/treg-access';
import { WorkspaceForm } from '@/app/workspace-form';
import type { AgentBudgets } from '@/lib/budgets';
import type { LifecycleState } from '@/lib/lifecycle';
import { mcpToolId } from '@/lib/mcp-allowlist';
import type { ConsentScope } from '@/lib/policy/scopes';
import { commitmentGrants, type CommitmentTool } from '@/lib/runtime/follow-ups/types';
import type { ModelProfiles } from '@/lib/runtime/model-profiles';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { accessSectionPanelHidden } from '@/lib/runtime/playground-ui';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import { startingTools } from '@/lib/starting-tools';
import { toolPrice } from '@/lib/tool-prices';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

const commitmentCopy: Record<CommitmentTool, string> = {
  'commitments.schedule_follow_up':
    'Sets itself a reminder, for example to check in again next week.',
  'commitments.wait_for_reply': 'Watches for an answer and picks the conversation up again.',
};

export function AccessWorkbench({
  agentId,
  agentName,
  lifecycle,
  budgets,
  usage,
  configurationVersion,
  approvalTools,
  approvalExpiresAfterHours,
  approvalOnReject,
  approvalSpendCents,
  channelActions,
  models,
  modelOptions,
  configurationId,
  enabledTools,
  enabledCommitmentTools,
  consentRequiredTools,
  consents,
  recipientSettings,
  hasAgentCredential,
  keySource,
  tregKeySource,
  tregGrants,
  mailboxEnabled,
  tregActivity,
  tregCaps,
  toolExceptions,
  toolAccessRevision,
  skills,
  skillIds,
  mcpConnections,
  mcpSelections,
  research,
}: {
  agentId: string;
  agentName: string;
  lifecycle: LifecycleState;
  budgets: AgentBudgets;
  usage: BudgetUsageView;
  configurationVersion: number;
  approvalTools: string[];
  approvalExpiresAfterHours: number | null;
  approvalOnReject: 'continue' | 'end';
  approvalSpendCents: number | null;
  models: ModelProfiles;
  modelOptions: ModelEditorOptions;
  configurationId: string;
  enabledTools: string[];
  enabledCommitmentTools: CommitmentTool[];
  channelActions: Parameters<typeof ReviewSettings>[0]['channelActions'];
  consentRequiredTools: ConsentScope[];
  consents: Workspace['consents'];
  recipientSettings: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
  hasAgentCredential: boolean;
  keySource: OpenRouterKeySource;
  tregKeySource: Workspace['tregKeySource'];
  toolExceptions: Workspace['agent']['toolExceptions'];
  toolAccessRevision: number;
  mailboxEnabled: boolean;
  tregActivity: Workspace['tregActivity'];
  tregGrants: Workspace['tregGrants'];
  tregCaps: { day: number | null; month: number | null };
  skills: { id: string; name: string; title: string; description: string; version: number }[];
  skillIds: string[];
  mcpConnections: McpPickerConnection[];
  mcpSelections: Workspace['mcpSelections'];
  research: Omit<Parameters<typeof ResearchAccess>[0], 'agentId'>;
}) {
  const attachedSkills = new Set(skillIds);
  const active = useSettingsSection();

  const commitmentToolSet = new Set(enabledCommitmentTools);
  const panels: Record<(typeof sections)[number]['id'], ReactNode> = {
    lifecycle: <LifecycleControls agentId={agentId} lifecycle={lifecycle} />,
    budgets: <BudgetSettings agentId={agentId} budgets={budgets} usage={usage} />,
    prices: <ToolPriceList research={research.keySource} />,
    approvals: (
      <ReviewSettings
        tregWrites={tregGrants
          .filter((g) => g.effect === 'write')
          .map((g) => ({ type: g.id, label: g.title }))}
        agentId={agentId}
        configurationVersion={configurationVersion}
        approvalTools={approvalTools}
        approvalExpiresAfterHours={approvalExpiresAfterHours}
        approvalOnReject={approvalOnReject}
        approvalSpendCents={approvalSpendCents}
        channelActions={channelActions}
      />
    ),
    commitments: (
      <section className="access-workbench space-y-4" aria-labelledby="commitment-permissions">
        <div className="editor-section-heading">
          <h2 id="commitment-permissions">Follow-ups</h2>
          <p className="muted">
            Let {agentName} come back to a conversation later by itself. What it wants to send then
            waits in Approvals.
          </p>
        </div>
        <div className="setting-list">
          {commitmentGrants.map(({ type, label }) => (
            <SettingSwitch
              key={type}
              action={saveCommitmentGrant}
              fields={{ agentId, type }}
              enabled={commitmentToolSet.has(type)}
              title={label}
              description={commitmentCopy[type]}
              badge={<PriceBadge price={toolPrice(type)} />}
            />
          ))}
        </div>
      </section>
    ),
    consent: (
      <ConsentSettings
        agentId={agentId}
        consentRequiredTools={consentRequiredTools}
        consents={consents}
        recipientSettings={recipientSettings}
        enabledTools={enabledTools}
      />
    ),
    skills: <SkillPicker agentId={agentId} skills={skills} selectedIds={skillIds} />,
    mcp: (
      <McpPicker
        key={mcpConnections.map(({ id, revision }) => `${id}:${revision}`).join(',')}
        agentId={agentId}
        connections={mcpConnections}
        selections={mcpSelections}
      />
    ),
    research: <ResearchAccess key={agentId} agentId={agentId} {...research} />,
    availability: (
      <ToolExceptions
        labels={{
          'email.send': 'Reply to email',
          ...startingTools,
          ...Object.fromEntries(tregGrants.map((g) => [g.id, g.title + ' · ' + g.effect])),
        }}
        key={toolAccessRevision}
        agentId={agentId}
        revision={toolAccessRevision}
        initial={toolExceptions}
        tools={[
          ...new Set([
            ...enabledTools,
            ...enabledCommitmentTools,
            ...(recipientSettings.selected ? ['people.introduce'] : []),
            ...(mailboxEnabled ? ['email.send'] : []),
            'memory.search',
            'memory.capture',
            'history.search',
            ...skills.filter((s) => attachedSkills.has(s.id)).map((s) => 'skill:' + s.name),
            ...mcpSelections.flatMap((s) => {
              const c = mcpConnections.find((c) => c.id === s.connectionId);
              return c ? s.toolNames.map((n) => mcpToolId(c.name, n)) : [];
            }),
          ]),
        ].sort()}
      />
    ),
    treg: (
      <TregAccess
        activity={tregActivity}
        grants={tregGrants}
        caps={tregCaps}
        revision={toolAccessRevision}
        agentId={agentId}
        enabledTools={enabledTools}
        keySource={tregKeySource}
      />
    ),
    models: (
      <>
        <AccessPanel
          agentId={agentId}
          agentName={agentName}
          hasAgentCredential={hasAgentCredential}
          keySource={keySource}
        />
        <section className="access-workbench" aria-labelledby="models-heading">
          <div className="editor-section-heading">
            <h3 id="models-heading">Which model it uses</h3>
            <p className="muted">
              One model decides what is worth answering and another writes. The defaults suit most
              agents.
            </p>
          </div>
          <WorkspaceForm
            revision={configurationId}
            action={saveConfiguration}
            label="Save models"
            configurationDraft
            saveState
          >
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="version" value={configurationVersion} />
            <input type="hidden" name="section" value="models" />
            <ModelProfilesEditor initial={models} options={modelOptions} />
          </WorkspaceForm>
        </section>
      </>
    ),
  };

  return (
    <div className="access-editor">
      <AgentSettingsNav />
      <div className="access-fields-body">
        {sections.map((section) => (
          <div
            key={section.id}
            className="access-section-panel"
            hidden={accessSectionPanelHidden(active, section.id)}
          >
            {panels[section.id]}
          </div>
        ))}
      </div>
    </div>
  );
}
