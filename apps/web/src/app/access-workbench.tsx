'use client';

import type { ReactNode } from 'react';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import { saveCommitmentGrant, saveFeedGrant } from '@/actions/policy';
import { AccessPanel } from '@/app/access-panel';
import { AgentSettingsNav } from '@/app/agent-settings-nav';
import { accessSections as sections } from '@/app/agent-settings-sections';
import { BudgetSettings, type BudgetUsageView } from '@/app/budget-settings';
import { LifecycleControls } from '@/app/lifecycle-controls';
import { ConsentSettings, ReviewSettings } from '@/app/policy-settings';
import { ResearchAccess } from '@/app/research-access';
import { McpPicker, type McpPickerConnection, SkillPicker } from '@/app/resource-pickers';
import { ToolExceptions } from '@/app/tool-exceptions';
import { TregAccess } from '@/app/treg-access';
import { WorkspaceForm } from '@/app/workspace-form';
import type { AgentBudgets } from '@/lib/budgets';
import type { LifecycleState } from '@/lib/lifecycle';
import { mcpToolId } from '@/lib/mcp-allowlist';
import type { ConsentScope } from '@/lib/policy/scopes';
import { commitmentGrants, type CommitmentTool } from '@/lib/runtime/follow-ups/types';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { accessSectionPanelHidden } from '@/lib/runtime/playground-ui';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { startingTools } from '@/lib/starting-tools';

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
  approvalOnReject,
  approvalSpendCents,
  channelActions,
  xAccount,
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
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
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
  const requestedSection = useSearchParams().get('access');
  const active = sections.find((section) => section.id === requestedSection)?.id ?? 'lifecycle';

  const commitmentToolSet = new Set(enabledCommitmentTools);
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
        approvalOnReject={approvalOnReject}
        approvalSpendCents={approvalSpendCents}
        channelActions={channelActions}
        xAccount={xAccount}
      />
    ),
    commitments: (
      <section className="access-workbench space-y-4" aria-labelledby="commitment-permissions">
        <div className="editor-section-heading">
          <h2 id="commitment-permissions">Commitment permissions</h2>
          <p className="muted">
            Create commitments in the current conversation. Drafts go to Approvals.
          </p>
        </div>
        {commitmentGrants.map(({ type, label }) => {
          const enabled = commitmentToolSet.has(type);
          return (
            <WorkspaceForm
              key={type}
              action={saveCommitmentGrant}
              label={`${enabled ? 'Disable' : 'Enable'} ${label.toLowerCase()}`}
            >
              <input type="hidden" name="agentId" value={agentId} />
              <input type="hidden" name="type" value={type} />
              <input type="hidden" name="enabled" value={String(!enabled)} />
              <p>
                {label} · {enabled ? 'Enabled' : 'Disabled'}
              </p>
            </WorkspaceForm>
          );
        })}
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
    feeds: active === 'feeds' && (
      <FeedAccess
        agentId={agentId}
        xAccount={xAccount}
        feedEnabled={enabledTools.includes('social.feed')}
      />
    ),
    research: <ResearchAccess key={agentId} agentId={agentId} {...research} />,
    availability: (
      <ToolExceptions
        labels={{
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
    openrouter: (
      <AccessPanel
        agentId={agentId}
        agentName={agentName}
        hasAgentCredential={hasAgentCredential}
        keySource={keySource}
      />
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

function FeedAccess({
  agentId,
  xAccount,
  feedEnabled,
}: {
  agentId: string;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  feedEnabled: boolean;
}) {
  return (
    <section className="access-workbench space-y-4" aria-labelledby="social-feeds-heading">
      <div className="editor-section-heading">
        <h2 id="social-feeds-heading">Social feeds</h2>
        <p className="muted">Let this agent read posts from its connected X home timeline.</p>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span>
          {xAccount.connection
            ? `@${xAccount.connection.username} · ${xAccount.connectionHealth}`
            : 'No X account connected.'}
        </span>
        <Link
          className="person-source-link"
          href={`/agents/${agentId}?tab=access&access=approvals#x-account`}
        >
          Manage X account
        </Link>
      </div>
      <WorkspaceForm
        action={saveFeedGrant}
        label={feedEnabled ? 'Disable feed access' : 'Enable feed access'}
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="enabled" value={String(!feedEnabled)} />
        <p>Feed access · {feedEnabled ? 'Enabled' : 'Disabled'}</p>
      </WorkspaceForm>
    </section>
  );
}
