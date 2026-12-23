import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { CompareWith, VersionActions } from '@/app/version-actions';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { SettingRow } from '@/components/setting-row';
import { Button } from '@/components/ui/button';
import { agentLinks } from '@/lib/agent-links';
import { configurationChanges } from '@/lib/configuration-changes';
import { refChoices, type VersionSummary } from '@/lib/configuration-ref';
import {
  getVersionAgent,
  versionHistory,
  versionSnapshots,
  versionSummaries,
} from '@/lib/server/version-refs';

type Search = { page?: string; left?: string; right?: string };
type VersionAgent = NonNullable<Awaited<ReturnType<typeof getVersionAgent>>>;

/** "mission.mainModel" as "main model": the part above it already names the rest. */
const fieldName = (field: string) =>
  field
    .split('.')
    .slice(-2)
    .join(', ')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase();

/** Who changed what and when, and the way back to how it was. */
export default async function VersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [agent, versions, search] = await Promise.all([
    getVersionAgent(id),
    versionSummaries(id),
    searchParams,
  ]);
  if (!agent || !versions.length) notFound();
  const opened = findVersion(versions, search.right);
  const now = new Date().toISOString();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="reading-column">
        <Clock now={now}>
          {opened ? (
            <OneVersion
              agentId={id}
              agent={agent}
              versions={versions}
              opened={opened}
              search={search}
            />
          ) : (
            <History agentId={id} agent={agent} versions={versions} search={search} />
          )}
        </Clock>
      </div>
    </main>
  );
}

const findVersion = (versions: VersionSummary[], ref?: string) =>
  versions.find(({ id }) => typeof ref === 'string' && id === ref.split(':')[0]);

function badges(version: { id: string }, versions: VersionSummary[], pin: string | null) {
  const latest = versions[0].id;
  return [
    version.id === (pin ?? latest) && 'in use',
    pin && version.id === latest && 'newest, not in use',
    ...(versions.find(({ id }) => id === version.id)?.tags ?? []),
  ].filter((badge) => typeof badge === 'string');
}

async function History({
  agentId,
  agent,
  versions,
  search,
}: {
  agentId: string;
  agent: VersionAgent;
  versions: VersionSummary[];
  search: Search;
}) {
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const { items, hasMore } = await versionHistory(agentId, page);
  return (
    <>
      <PageHeading
        title="Versions"
        description={
          agent.pin && agent.pin !== versions[0].id
            ? `${agent.name} works with an earlier version. Newer changes wait.`
            : `Every change you save to ${agent.name} is kept, so you can always go back.`
        }
        trail={[
          { href: agentLinks.today(agentId), label: agent.name },
          { href: agentLinks.settings(agentId), label: 'Settings' },
        ]}
      />
      <div className="group-surface">
        {items.map((item) => (
          <SettingRow
            key={item.id}
            href={agentLinks.versions(agentId, { right: item.id })}
            label={<Moment at={item.createdAt.toISOString()} />}
            value={
              <>
                <span className="version-changed">
                  {item.changed
                    ? item.changed.length
                      ? `Changed ${item.changed.map((part) => part.toLowerCase().replace('ai ', 'AI ').replace(' x', ' X')).join(', ')}`
                      : 'Saved without a change'
                    : 'The first version'}
                </span>
                <small className="version-by">
                  {[
                    `Version ${item.version} by ${item.actor}`,
                    ...badges(item, versions, agent.pin),
                  ].join(' · ')}
                </small>
              </>
            }
          />
        ))}
      </div>
      {(page > 1 || hasMore) && (
        <nav className="page-steps" aria-label="Version pages">
          {page > 1 && (
            <Button asChild variant="outline">
              <Link href={agentLinks.versions(agentId, { page: page - 1 })}>Newer</Link>
            </Button>
          )}
          {hasMore && (
            <Button asChild variant="outline">
              <Link href={agentLinks.versions(agentId, { page: page + 1 })}>Older</Link>
            </Button>
          )}
        </nav>
      )}
    </>
  );
}

async function OneVersion({
  agentId,
  agent,
  versions,
  opened,
  search,
}: {
  agentId: string;
  agent: VersionAgent;
  versions: VersionSummary[];
  opened: VersionSummary;
  search: Search;
}) {
  const other =
    findVersion(versions, search.left) ??
    versions.find(({ version }) => version < opened.version) ??
    versions.find(({ id }) => id !== opened.id);
  const leftRef = findVersion(versions, search.left) ? search.left! : other?.id;
  const snapshots = await versionSnapshots(agentId, [opened.id, ...(other ? [other.id] : [])]);
  const after = snapshots.find(({ id }) => id === opened.id)!;
  const before = snapshots.find(({ id }) => id === other?.id);
  const changes = before && before.id !== after.id ? configurationChanges(before, after) : [];
  return (
    <>
      <PageHeading
        title={`Version ${opened.version}`}
        description={
          <>
            Saved <Moment at={after.createdAt.toISOString()} as="sentence" /> by {after.actor}
            {badges(opened, versions, agent.pin).map((badge) => ` · ${badge}`)}
          </>
        }
        trail={[
          { href: agentLinks.today(agentId), label: agent.name },
          { href: agentLinks.settings(agentId), label: 'Settings' },
          { href: agentLinks.versions(agentId), label: 'Versions' },
        ]}
        action={
          <VersionActions
            agentId={agentId}
            name={agent.name}
            version={opened}
            latest={versions[0]}
            pin={agent.pin}
            named={Object.fromEntries(
              versions.flatMap(({ id, tags }) => tags.map((tag) => [tag, id])),
            )}
            compare={
              leftRef &&
              `/evaluations?${new URLSearchParams({ agent: agentId, left: leftRef, right: search.right ?? opened.id }).toString()}`
            }
          />
        }
      />
      {other && leftRef && (
        <section id="compare" className="version-compare">
          <CompareWith
            agentId={agentId}
            right={opened.id}
            left={leftRef}
            options={refChoices(versions, false, [leftRef]).filter(
              ({ value }) => value.split(':')[0] !== opened.id,
            )}
          />
          {!changes.length && <p className="muted">Both say the same.</p>}
          {changes.map(({ part, changes: fields }) => (
            <Group key={part} title={part}>
              {fields.map((change) => (
                <div key={change.field} className="version-change">
                  {change.field && <h3>{fieldName(change.field)}</h3>}
                  <div>
                    <span>Before</span>
                    <p className="preserve-text">{change.before || 'Nothing'}</p>
                  </div>
                  <div>
                    <span>After</span>
                    <p className="preserve-text">{change.after || 'Nothing'}</p>
                  </div>
                </div>
              ))}
            </Group>
          ))}
        </section>
      )}
    </>
  );
}
