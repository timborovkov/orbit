import { saveConfiguration } from '@/actions/workspace';
import { ProfilePictureEditor } from '@/app/profile-picture-editor';
import { WrittenSections } from '@/app/written-sections';
import { EditRow } from '@/components/edit-row';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import { briefValues } from '@/lib/brief-texts';
import type { FormValues } from '@/lib/form-values';
import type { AgentConfig } from '@/lib/runtime/config';

/** Who the agent is and how it should work, set like a text to read. */
export function AgentBrief({
  id,
  name,
  pictureKey,
  version,
  config,
  storageReady,
}: {
  id: string;
  name: string;
  pictureKey: string | null;
  version: number;
  config: AgentConfig;
  storageReady: boolean;
}) {
  const values: FormValues = [
    ['agentId', id],
    ['version', String(version)],
    ['section', 'brief'],
    ...briefValues(config),
  ];
  const zone = config.timeZone ?? 'UTC';
  return (
    <>
      <div className="group-surface brief-identity">
        <EditRow
          label="Who it is"
          title="Name, picture and time zone"
          value={[config.name, config.role, `on ${zone.replaceAll('_', ' ')} time`]
            .filter(Boolean)
            .join(' · ')}
          action={saveConfiguration}
          values={values}
          owns={['name', 'role', 'timeZone']}
        >
          <ProfilePictureEditor
            id={id}
            name={name}
            pictureKey={pictureKey}
            configured={storageReady}
          />
          <Field>
            <FieldLabel htmlFor="agent-name">Name</FieldLabel>
            <Input id="agent-name" name="name" required maxLength={80} defaultValue={config.name} />
          </Field>
          <Field>
            <FieldLabel htmlFor="agent-role">Role</FieldLabel>
            <Input
              id="agent-role"
              name="role"
              maxLength={12_000}
              placeholder="Customer support specialist"
              defaultValue={config.role}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="agent-time-zone">Time zone</FieldLabel>
            <Input
              id="agent-time-zone"
              name="timeZone"
              list="agent-time-zones"
              placeholder="UTC"
              defaultValue={config.timeZone}
              aria-describedby="agent-time-zone-hint"
            />
            <FieldDescription id="agent-time-zone-hint">
              Everything it does at a time of day follows it.
            </FieldDescription>
            <datalist id="agent-time-zones">
              {Intl.supportedValuesOf('timeZone').map((value) => (
                <option key={value} value={value} />
              ))}
            </datalist>
          </Field>
        </EditRow>
      </div>
      <WrittenSections
        texts={config}
        values={values}
        action={saveConfiguration}
        rewrite={{
          label: `Ask ${name} to rewrite this`,
          href: {
            mission: agentLinks.chat(id, { rewrite: 'mission' }),
            instructions: agentLinks.chat(id, { rewrite: 'instructions' }),
            personality: agentLinks.chat(id, { rewrite: 'personality' }),
            engagementCriteria: agentLinks.chat(id, { rewrite: 'engagementCriteria' }),
          },
        }}
      />
    </>
  );
}
