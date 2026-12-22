'use client';

import type { ReactNode } from 'react';

import { saveConfiguration } from '@/actions/workspace';
import { AccessPanel } from '@/app/access-panel';
import { AgentSettingsNav, useSettingsSection } from '@/app/agent-settings-nav';
import { settingsSections as sections } from '@/app/agent-settings-sections';
import { BudgetSettings, type BudgetUsageView } from '@/app/budget-settings';
import { LifecycleControls } from '@/app/lifecycle-controls';
import { type ModelEditorOptions, ModelProfilesEditor } from '@/app/model-profiles-editor';
import { ConsentSettings, ReviewSettings } from '@/app/policy-settings';
import { ResearchAccess } from '@/app/research-access';
import { McpPicker, type McpPickerConnection, SkillPicker } from '@/app/resource-pickers';
import { TregAccess } from '@/app/treg-access';
import { WorkspaceForm } from '@/app/workspace-form';
import type { AgentBudgets } from '@/lib/budgets';
import type { LifecycleState } from '@/lib/lifecycle';
import type { ConsentScope } from '@/lib/policy/scopes';
import type { ModelProfiles } from '@/lib/runtime/model-profiles';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { accessSectionPanelHidden } from '@/lib/runtime/playground-ui';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

export function AccessWorkbench({
  agentId,
  agentName,
  lifecycle,
  budgets,
  usage,
  configurationVersion,
  approvalTools,
  approvalExpiresAfterHours,
  approvalSpendCents,
  channelActions,
  models,
  modelOptions,
  configurationId,
  enabledTools,
  consentRequiredTools,
  consents,
  recipientSettings,
  hasAgentCredential,
  keySource,
  tregKeySource,
  tregGrants,
  tregActivity,
  tregCaps,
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
  approvalSpendCents: number | null;
  models: ModelProfiles;
  modelOptions: ModelEditorOptions;
  configurationId: string;
  enabledTools: string[];
  channelActions: Parameters<typeof ReviewSettings>[0]['channelActions'];
  consentRequiredTools: ConsentScope[];
  consents: Workspace['consents'];
  recipientSettings: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
  hasAgentCredential: boolean;
  keySource: OpenRouterKeySource;
  tregKeySource: Workspace['tregKeySource'];
  toolAccessRevision: number;
  tregActivity: Workspace['tregActivity'];
  tregGrants: Workspace['tregGrants'];
  tregCaps: { day: number | null; month: number | null };
  skills: { id: string; name: string; title: string; description: string; version: number }[];
  skillIds: string[];
  mcpConnections: McpPickerConnection[];
  mcpSelections: Workspace['mcpSelections'];
  research: Omit<Parameters<typeof ResearchAccess>[0], 'agentId'>;
}) {
  const active = useSettingsSection();

  const panels: Record<(typeof sections)[number]['id'], ReactNode> = {
    lifecycle: <LifecycleControls agentId={agentId} lifecycle={lifecycle} />,
    budgets: <BudgetSettings agentId={agentId} budgets={budgets} usage={usage} />,
    approvals: (
      <ReviewSettings
        tregWrites={tregGrants
          .filter((g) => g.effect === 'write')
          .map((g) => ({ type: g.id, label: g.title }))}
        agentId={agentId}
        configurationVersion={configurationVersion}
        approvalTools={approvalTools}
        approvalExpiresAfterHours={approvalExpiresAfterHours}
        approvalSpendCents={approvalSpendCents}
        channelActions={channelActions}
      />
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
