import { saveConfiguration } from '@/actions/workspace';
import { ProfilePictureEditor } from '@/app/profile-picture-editor';
import { WorkspaceField } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import type { StoredAgentConfig } from '@/lib/runtime/config';

/** Who the agent is and how it should work, written the way you would brief a new colleague. */
export function AgentBrief({
  id,
  name,
  pictureKey,
  configurationId,
  version,
  config,
  storageReady,
}: {
  id: string;
  name: string;
  pictureKey: string | null;
  configurationId: string;
  version: number;
  config: StoredAgentConfig;
  storageReady: boolean;
}) {
  return (
    <section className="agent-brief" aria-labelledby="agent-brief-title">
      <header className="editor-section-heading">
        <h2 id="agent-brief-title">Brief</h2>
        <p className="muted">
          This is all {name} knows about its job. Write it as you would for a new colleague.
        </p>
      </header>
      <div className="brief-picture">
        <ProfilePictureEditor
          id={id}
          name={name}
          pictureKey={pictureKey}
          configured={storageReady}
        />
      </div>
      <WorkspaceForm
        revision={configurationId}
        action={saveConfiguration}
        label="Save brief"
        configurationDraft
        saveHint={`${name} follows the new brief from its next run. You can always go back to an earlier brief.`}
        saveState
      >
        <input type="hidden" name="agentId" value={id} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="section" value="brief" />
        <div className="brief-pair">
          <WorkspaceField
            className="brief-field"
            id="agent-name"
            name="name"
            label="Name"
            initialValue={config.name}
            required
            maxLength={80}
          />
          <WorkspaceField
            className="brief-field"
            id="agent-role"
            name="role"
            label="Role"
            initialValue={config.role}
            placeholder="Customer support specialist"
          />
        </div>
        <WorkspaceField
          className="brief-field"
          id="agent-mission"
          name="mission"
          label="Mission"
          initialValue={config.mission}
          markdown
          compactMarkdown
          maxLength={2000}
          description="The result you want, in a few sentences."
          placeholder="Help customers resolve billing questions, so they rarely need to write twice."
        />
        <WorkspaceField
          className="brief-field"
          id="agent-instructions"
          name="instructions"
          label="Instructions"
          initialValue={config.instructions}
          markdown
          description="How to do the job: the steps, what it must never do, and when to bring in a person."
          placeholder={
            'Check the help centre before you answer.\nNever promise a refund. Hand those to a person.\nIf you are not sure, say so and ask.'
          }
        />
        <div className="brief-pair">
          <WorkspaceField
            className="brief-field"
            id="agent-personality"
            name="personality"
            label="Personality"
            initialValue={config.personality}
            markdown
            compactMarkdown
            description="How it sounds. An example sentence helps most."
            placeholder="Warm, direct and brief. Uses first names and skips the small talk."
          />
          <WorkspaceField
            className="brief-field"
            id="agent-engagementCriteria"
            name="engagementCriteria"
            label="Who to respond to"
            initialValue={config.engagementCriteria}
            markdown
            compactMarkdown
            description="What deserves an answer, and what to leave alone."
            placeholder={
              'Answer: people asking how something works, or stuck on a problem we solve.\nSkip: jokes, arguments, recruiters.'
            }
          />
        </div>
      </WorkspaceForm>
    </section>
  );
}
