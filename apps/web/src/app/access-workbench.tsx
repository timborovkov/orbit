'use client';

import { type ReactNode, useEffect, useState } from 'react';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import {
  BookOpen,
  CalendarClock,
  Globe,
  KeyRound,
  PauseCircle,
  Plug,
  Scale,
  ShieldCheck,
  WalletCards,
} from 'lucide-react';

import { saveCommitmentGrant, saveFeedGrant } from '@/actions/policy';
import { AccessPanel } from '@/app/access-panel';
import { BudgetSettings, type BudgetUsageView } from '@/app/budget-settings';
import { LifecycleControls } from '@/app/lifecycle-controls';
import { ConsentSettings, ReviewSettings } from '@/app/policy-settings';
import { ResearchAccess } from '@/app/research-access';
import { McpPicker, type McpPickerConnection, SkillPicker } from '@/app/resource-pickers';
import { ToolExceptions } from '@/app/tool-exceptions';
import { TregAccess } from '@/app/treg-access';
import { WorkspaceForm } from '@/app/workspace-form';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import { cn } from '@/lib/utils';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

const sections = [
  { id: 'lifecycle', category: 'Operation', title: 'Lifecycle', icon: PauseCircle },
  { id: 'budgets', category: 'Operation', title: 'Budgets', icon: WalletCards },
  { id: 'approvals', category: 'Permissions', title: 'Approval rules', icon: Scale },
  { id: 'commitments', category: 'Permissions', title: 'Commitments', icon: CalendarClock },
  { id: 'consent', category: 'Permissions', title: 'Consent', icon: ShieldCheck },
  { id: 'availability', category: 'Permissions', title: 'Tool availability', icon: ShieldCheck },
  { id: 'skills', category: 'Tools and connections', title: 'Skills', icon: BookOpen },
  { id: 'mcp', category: 'Tools and connections', title: 'MCP', icon: Plug },
  { id: 'feeds', category: 'Tools and connections', title: 'Social feeds', icon: Globe },
  { id: 'research', category: 'Tools and connections', title: 'Web research', icon: Globe },
  { id: 'treg', category: 'Tools and connections', title: 'Treg', icon: Plug },
  { id: 'openrouter', category: 'Tools and connections', title: 'OpenRouter', icon: KeyRound },
] as const;

const sectionGroups = ['Operation', 'Permissions', 'Tools and connections'].map((title) => ({
  title,
  entries: sections.filter((section) => section.category === title),
}));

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

  function selectSection(id: string) {
    if (id === active) return;
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'access');
    url.searchParams.set('access', id);
    window.history.pushState(null, '', url);
  }

  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 900px)');
    const sync = () => {
      setCompact(media.matches);
    };
    sync();
    media.addEventListener('change', sync);
    return () => {
      media.removeEventListener('change', sync);
    };
  }, []);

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
      {compact ? (
        <div className="access-sections-compact">
          <label className="field-hint" htmlFor="access-section-compact">
            Access settings
          </label>
          <Select
            value={active}
            onValueChange={(value) => {
              selectSection(value);
            }}
          >
            <SelectTrigger
              id="access-section-compact"
              className="w-full"
              aria-label="Access section"
            >
              <SelectValue placeholder="Section" />
            </SelectTrigger>
            <SelectContent>
              {sectionGroups.map((group) => (
                <SelectGroup key={group.title}>
                  <SelectLabel className="task-group-label">{group.title}</SelectLabel>
                  {group.entries.map((section) => (
                    <SelectItem key={section.id} value={section.id}>
                      {section.title}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="access-sections-shell">
          <nav className="access-sections" aria-label="Access sections">
            {sectionGroups.map((group) => (
              <div className="access-nav-group" key={group.title}>
                <p className="task-group-label">{group.title}</p>
                {group.entries.map((section) => (
                  <button
                    key={section.id}
                    type="button"
                    aria-pressed={active === section.id}
                    className={cn(active === section.id && 'is-active')}
                    onClick={() => {
                      selectSection(section.id);
                    }}
                  >
                    <section.icon size={16} aria-hidden="true" />
                    {section.title}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </div>
      )}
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
    <section className="access-workbench" aria-labelledby="social-feeds-heading">
      <div className="editor-section-heading">
        <h2 id="social-feeds-heading">Social feeds</h2>
        <p className="muted">Let this agent read posts from its connected X home timeline.</p>
      </div>
      <p>
        {xAccount.connection
          ? `@${xAccount.connection.username} · ${xAccount.connectionHealth}`
          : 'No X account connected.'}{' '}
        <Link
          className="underline underline-offset-2"
          href={`/agents/${agentId}?tab=access&access=approvals#x-account`}
        >
          Manage X account
        </Link>
      </p>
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
