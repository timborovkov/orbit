import { StartingTools } from '@/app/starting-tools';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { SettingRow } from '@/components/setting-row';
import { getTemplates } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';

/** The first line of a mission, without its formatting. */
const firstLine = (text: string) =>
  text
    .replaceAll(/[*_`#>]/g, '')
    .split('\n')
    .find((line) => line.trim())
    ?.trim();

export default async function TemplatesPage() {
  const { items, workspace, options } = await getTemplates();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="reading-column">
        <PageHeading
          title="Templates"
          description="What a new agent starts with. Agents you already have stay as they are."
          trail={[{ href: '/settings', label: 'Settings' }]}
        />
        <div className="group-surface">
          {items.map(({ id, title, config }) => {
            const about = firstLine(config.mission) ?? config.role;
            return (
              <SettingRow
                key={id}
                label={title}
                value={about || 'Starts empty'}
                unset={!about}
                href={`/templates/${encodeURIComponent(id)}`}
              />
            );
          })}
        </div>
        {workspace && (
          <Group title="For every template">
            <StartingTools
              options={options}
              revision={workspace.revision}
              initial={workspace.defaults}
            />
          </Group>
        )}
      </div>
    </main>
  );
}
