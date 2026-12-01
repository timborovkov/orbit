import { ChevronDown, Layers } from 'lucide-react';

import { saveTemplate } from '@/actions/workspace';
import { ConfigFields } from '@/app/config-fields';
import { StartingTools } from '@/app/starting-tools';
import { WorkspaceForm } from '@/app/workspace-form';
import { getModelEditorOptions } from '@/lib/server/model-catalog';
import { getTemplates } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';
export default async function Templates() {
  const [{ items, workspace, options }, modelOptions] = await Promise.all([
    getTemplates(),
    getModelEditorOptions(),
  ]);
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="page-heading">
        <div>
          <h1>Templates</h1>
          <p className="muted">
            Defaults for new agents. Existing agents keep their own configuration.
          </p>
        </div>
      </div>
      <div className="template-list">
        {workspace && (
          <details className="template-row">
            <summary>
              <Layers size={18} />
              <div>
                <h2>Workspace starting tools</h2>
                <p className="muted">Inherited by every template</p>
              </div>
              <ChevronDown size={14} />
            </summary>
            <StartingTools
              options={options}
              key={workspace.revision}
              revision={workspace.revision}
              initial={workspace.defaults}
            />
          </details>
        )}
        {items.map((template) => (
          <details key={template.id} className="template-row" name="template-editor">
            <summary>
              <Layers size={18} aria-hidden="true" />
              <div>
                <h2>{template.title}</h2>
                <p className="muted">{template.config.role || 'Blank configuration'}</p>
              </div>
              <span className="state-label">Revision {template.revision}</span>
              <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
            </summary>
            <WorkspaceForm
              revision={template.revision}
              action={saveTemplate}
              label="Save template defaults"
              configurationDraft
              saveHint="These defaults apply to agents created from this template in the future."
              saveState
            >
              <input type="hidden" name="templateId" value={template.id} />
              <input type="hidden" name="revision" value={template.revision} />
              <ConfigFields
                template
                config={template.config}
                prefix={template.id}
                modelOptions={modelOptions}
              />
            </WorkspaceForm>
            <details className="template-tool-settings form-disclosure">
              <summary>Starting tools and flow exceptions</summary>
              <StartingTools
                options={options}
                key={template.revision + ':tools'}
                initial={template.toolDefaults}
                workspace={workspace?.defaults}
                template={template.id}
                revision={template.revision}
              />
            </details>
          </details>
        ))}
      </div>
    </main>
  );
}
