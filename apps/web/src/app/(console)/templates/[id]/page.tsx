import { notFound } from 'next/navigation';

import { saveTemplate } from '@/actions/workspace';
import { XSearchFields } from '@/app/discovery-fields';
import { ModelProfilesEditor } from '@/app/model-profiles-editor';
import { StartingTools } from '@/app/starting-tools';
import { templateValues } from '@/app/template-values';
import { WrittenSections } from '@/app/written-sections';
import { EditRow } from '@/components/edit-row';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { getModelEditorOptions } from '@/lib/server/model-catalog';
import { getTemplates } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';

/** One template, read like the brief of an agent. */
export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, { items, workspace, options }, modelOptions] = await Promise.all([
    params,
    getTemplates(),
    getModelEditorOptions(),
  ]);
  const template = items.find((item) => item.id === decodeURIComponent(id));
  if (!template) notFound();
  const { config } = template;
  const values = templateValues(template);
  const searches = configuredXQueries(config);
  const { modelId } = config.models.defaults.main;
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="reading-column">
        <PageHeading
          title={template.title}
          trail={[
            { href: '/settings', label: 'Settings' },
            { href: '/templates', label: 'Templates' },
          ]}
        />
        <div className="group-surface brief-identity">
          <EditRow
            label="Role"
            value={config.role || 'Not set'}
            unset={!config.role}
            action={saveTemplate}
            values={values}
            owns={['role']}
          >
            <Field>
              <FieldLabel htmlFor="template-role">Role</FieldLabel>
              <Input
                id="template-role"
                name="role"
                maxLength={12_000}
                placeholder="Customer support specialist"
                defaultValue={config.role}
              />
            </Field>
          </EditRow>
        </div>
        <WrittenSections texts={config} values={values} action={saveTemplate} />
        <Group title="It also starts with">
          <EditRow
            label="Searches on X"
            value={
              searches.length
                ? `${searches.map(({ query }) => query).join(', ')}${config.xDiscoveryPaused ? ' (off)' : ''}`
                : 'None'
            }
            unset={!searches.length}
            size="wide"
            action={saveTemplate}
            values={values}
            owns={['xDiscoveryPaused', 'xSearchQuerySettings']}
          >
            <XSearchFields
              prefix="template"
              initialQueries={searches}
              initialPaused={config.xDiscoveryPaused ?? false}
            />
          </EditRow>
          <EditRow
            label="AI model"
            value={modelOptions.models.find((model) => model.id === modelId)?.name ?? modelId}
            action={saveTemplate}
            values={values}
            owns={['models']}
          >
            <ModelProfilesEditor initial={config.models} options={modelOptions} />
          </EditRow>
          <StartingTools
            options={options}
            template={template.id}
            revision={template.revision}
            initial={template.toolDefaults}
            workspaceGrant={workspace?.defaults.grant}
          />
        </Group>
      </div>
    </main>
  );
}
