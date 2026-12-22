import { notFound } from 'next/navigation';

import { saveConfiguration } from '@/actions/workspace';
import { AccessPanel } from '@/app/access-panel';
import { BudgetSettings } from '@/app/budget-settings';
import { ModelProfilesEditor } from '@/app/model-profiles-editor';
import { OpenTarget } from '@/app/open-target';
import { WorkspaceForm } from '@/app/workspace-form';
import { Group } from '@/components/group';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import { getAgent, getAgentKey, getAgentUsage } from '@/lib/server/agent-queries';
import { getModelEditorOptions } from '@/lib/server/model-catalog';

/** What an administrator sets once: limits, the model and its key, and earlier versions. */
export default async function AgentSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, key, { usage }, options] = await Promise.all([
    getAgent(id),
    getAgentKey(id),
    getAgentUsage(id),
    getModelEditorOptions(),
  ]);
  if (!view) notFound();
  const { agent, current } = view;
  return (
    <>
      <section id="spending">
        <BudgetSettings agentId={id} budgets={agent.budgets} usage={usage} />
      </section>
      <section id="model">
        <AccessPanel
          agentId={id}
          agentName={agent.name}
          hasAgentCredential={key.hasAgentCredential}
          keySource={key.keySource}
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
            revision={current.id}
            action={saveConfiguration}
            label="Save models"
            configurationDraft
            saveState
          >
            <input type="hidden" name="agentId" value={id} />
            <input type="hidden" name="version" value={current.version} />
            <input type="hidden" name="section" value="models" />
            <ModelProfilesEditor initial={current.config.models} options={options} />
          </WorkspaceForm>
        </section>
      </section>
      <Group title="More">
        <SettingRow
          label="Approval rules"
          value="What it asks you about first"
          href={agentLinks.abilities(id, 'approvals')}
        />
        <SettingRow label="Memory" value="What it remembers" href={agentLinks.memory(id)} />
        <SettingRow
          label="Versions"
          value="See, compare and go back to earlier briefs"
          href={agentLinks.versions(id)}
        />
      </Group>
      <OpenTarget />
    </>
  );
}
