import { notFound } from 'next/navigation';

import { saveAgentBudgets } from '@/actions/lifecycle';
import { ArchiveAgentRow } from '@/app/agent-archive';
import { AgentModelSettings } from '@/app/agent-model-settings';
import { ApprovalLimits } from '@/app/approval-limits';
import { BudgetFields } from '@/app/budget-settings';
import { MemoryRetentionRow } from '@/app/memory-retention';
import { Clock, Moment } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { ToolPricesRow } from '@/app/tool-prices-row';
import { EditRow } from '@/components/edit-row';
import { Group } from '@/components/group';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import { spendingSummary } from '@/lib/budget-money';
import { getAgent, getAgentKey, getAgentUsage } from '@/lib/server/agent-queries';
import { getModelEditorOptions } from '@/lib/server/model-catalog';
import { getWebResearchAccess } from '@/lib/server/research-queries';

/** What an administrator sets once, each as one line that says what is true now. */
export default async function AgentSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, { keySource }, { usage }, options, research] = await Promise.all([
    getAgent(id),
    getAgentKey(id),
    getAgentUsage(id),
    getModelEditorOptions(),
    getWebResearchAccess(id),
  ]);
  if (!view) notFound();
  const { agent, current } = view;
  const now = new Date().toISOString();
  return (
    <div className="reading-column">
      <Group title="Settings">
        <EditRow
          id="spending"
          label="Spending limits"
          value={spendingSummary(agent.budgets, usage)}
          description="At a limit it stops until the next day or month begins, on UTC time."
          action={saveAgentBudgets}
        >
          <BudgetFields agentId={id} budgets={agent.budgets} usage={usage} />
        </EditRow>
        <ToolPricesRow research={{ keySource: research.keySource, treg: research.treg }} />
        <AgentModelSettings
          agentId={id}
          name={agent.name}
          version={current.version}
          models={current.config.models}
          options={options}
          keySource={keySource}
        />
        <ApprovalLimits
          agentId={id}
          version={current.version}
          settings={current.approvalSettings ?? agent}
        />
        <MemoryRetentionRow
          agentId={id}
          retention={{
            factDays: agent.memoryFactRetentionDays,
            noteDays: agent.memoryNoteRetentionDays,
            outcomeDays: agent.memoryOutcomeRetentionDays,
            intervalDays: agent.memoryMaintenanceIntervalDays,
          }}
        />
        <SettingRow
          label="Versions"
          value={
            agent.pinnedConfigurationId && agent.pinnedConfigurationId !== current.id ? (
              'Works with an earlier version'
            ) : (
              <Clock now={now}>
                Last changed <Moment at={current.createdAt.toISOString()} as="sentence" />
              </Clock>
            )
          }
          href={agentLinks.versions(id)}
        />
        {!agent.archivedAt && <ArchiveAgentRow agentId={id} name={agent.name} />}
      </Group>
      <OpenTarget />
    </div>
  );
}
