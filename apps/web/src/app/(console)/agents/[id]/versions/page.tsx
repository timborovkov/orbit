import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { updateVersionRef } from '@/actions/version-refs';
import { PageHeading } from '@/components/page-heading';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import { configurationDiff } from '@/lib/configuration-diff';
import { refChoices, type VersionSummary } from '@/lib/configuration-ref';
import { configSchema } from '@/lib/runtime/config';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { getVersionAgent, versionSnapshots, versionSummaries } from '@/lib/server/version-refs';

type Search = {
  all?: string;
  page?: string;
  number?: string;
  left?: string;
  right?: string;
  error?: string;
};
export default async function VersionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [agent, versions, q] = await Promise.all([
    getVersionAgent(id),
    versionSummaries(id),
    searchParams,
  ]);
  const latest = versions[0];
  if (!agent || !latest) notFound();
  const active = versions.find((v) => v.id === agent.pin) ?? latest;
  const path = agentLinks.versions(id);

  const find = (ref?: string) =>
    versions.find((v) => v.id === (typeof ref === 'string' ? ref.split(':')[0] : undefined));
  const right = find(q.right) ?? latest;
  const left =
    find(q.left) ??
    (right.id === active.id ? versions.find((v) => v.version < right.version) : active) ??
    active;
  const leftRef = find(q.left) ? q.left! : left.id;
  const rightRef = find(q.right) ? q.right! : right.id;
  const sections = await compareSnapshots(id, left.id, right.id);
  const options = refChoices(versions, false, [leftRef, rightRef]);

  return (
    <main className="workspace-main version-workspace" id="main" tabIndex={-1}>
      <PageHeading
        title="Versions"
        description={
          agent.pin
            ? `Pinned to v${active.version} · Editing v${latest.version}`
            : `Following latest · v${latest.version}`
        }
        trail={[
          { href: agentLinks.today(id), label: agent.name },
          { href: agentLinks.settings(id), label: 'Settings' },
        ]}
      />
      {q.error && <p role="alert">{q.error}</p>}
      <VersionHistory versions={versions} active={active} latest={latest} path={path} q={q} />
      <section id="compare">
        <h2>Compare versions</h2>
        <form>
          <label>
            From{' '}
            <ChoiceSelect aria-label="From" name="left" defaultValue={leftRef} options={options} />
          </label>
          <label>
            To{' '}
            <ChoiceSelect aria-label="To" name="right" defaultValue={rightRef} options={options} />
          </label>
          <Button variant="outline">Compare</Button>
        </form>
        <p>
          v{left.version} → v{right.version}
        </p>
        {left.id === right.id ? (
          <p>Choose two different versions to see changes.</p>
        ) : (
          <>
            {sections.length ? (
              sections.map(({ section, changes }) => (
                <section key={section}>
                  <h3>{section}</h3>
                  <dl>
                    {changes.map((change) => (
                      <div key={change.field}>
                        <dt>{change.field}</dt>
                        <dd className="version-change">
                          <div>
                            <span>From v{left.version}</span>
                            <pre>{change.before || 'Empty'}</pre>
                          </div>
                          <div>
                            <span>To v{right.version}</span>
                            <pre>{change.after || 'Empty'}</pre>
                          </div>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))
            ) : (
              <p>These versions have identical effective settings.</p>
            )}
            <Link
              href={
                '/evaluations?' +
                new URLSearchParams({ agent: id, left: leftRef, right: rightRef }).toString()
              }
            >
              Compare these versions on your cases
            </Link>
          </>
        )}
      </section>
      <VersionControls id={id} versions={versions} right={right} latest={latest} pin={agent.pin} />
    </main>
  );
}

function VersionHistory({
  versions,
  active,
  latest,
  path,
  q,
}: {
  versions: VersionSummary[];
  active: VersionSummary;
  latest: VersionSummary;
  path: string;
  q: Search;
}) {
  const all = q.all === '1';
  const rows = q.number
    ? versions.filter((v) => v.version === Number(q.number))
    : all
      ? versions
      : versions.filter((v) => v.tags.length || v.id === active.id || v.id === latest.id);
  const pages = Math.max(1, Math.ceil(rows.length / 20));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(q.page)) || 1));
  return (
    <section>
      <h2>Version history</h2>
      <nav className="version-history-filters" aria-label="Version history filter">
        <Link aria-current={!all && !q.number ? 'page' : undefined} href={path}>
          Active and tagged
        </Link>
        <Link aria-current={all && !q.number ? 'page' : undefined} href={path + '?all=1'}>
          All versions
        </Link>
      </nav>
      <form>
        <label>
          Find version{' '}
          <Input type="number" min="1" name="number" className="w-28" defaultValue={q.number} />
        </label>
        <Button variant="outline">Find</Button>
      </form>
      {rows.slice((page - 1) * 20, page * 20).map((v) => (
        <div className="version-history-row" key={v.id}>
          <strong>v{v.version}</strong>{' '}
          {[v.id === active.id && 'Active', v.id === latest.id && 'Latest', ...v.tags]
            .filter(Boolean)
            .join(' · ')}{' '}
          <Link href={path + '?right=' + v.id + '#compare'}>Compare</Link>
        </div>
      ))}
      {!rows.length && <p>No matching version.</p>}
      {pages > 1 && (
        <nav aria-label="Version history pages">
          {page > 1 && <Link href={path + `?all=${Number(all)}&page=${page - 1}`}>Previous</Link>}{' '}
          Page {page} of {pages}{' '}
          {page < pages && <Link href={path + `?all=${Number(all)}&page=${page + 1}`}>Next</Link>}
        </nav>
      )}
    </section>
  );
}

async function compareSnapshots(id: string, leftId: string, rightId: string) {
  const snapshots = await versionSnapshots(id, [leftId, rightId]);
  const effective = (key: string) => {
    const snap = snapshots.find((s) => s.id === key)!;
    const config = configSchema.parse(snap.config);
    return {
      Identity: { Name: config.name, Role: config.role, Personality: config.personality },
      Mission: {
        Mission: config.mission,
        Instructions: config.instructions,
        'Who to respond to': config.engagementCriteria,
      },
      Models: config.models,
      Routines: config.routines ?? {},
      'Suggested X searches': {
        Searches: configuredXQueries(config),
        Paused: config.xDiscoveryPaused,
      },
      Approvals: snap.approvalSettings,
    };
  };
  const before = effective(leftId),
    after = effective(rightId);
  return (Object.keys(before) as (keyof typeof before)[])
    .map((section) => ({ section, changes: configurationDiff(before[section], after[section]) }))
    .filter((group) => group.changes.length);
}

function VersionControls({
  id,
  versions,
  right,
  latest,
  pin,
}: {
  id: string;
  versions: VersionSummary[];
  right: VersionSummary;
  latest: VersionSummary;
  pin: string | null;
}) {
  const hidden = (op: string, target: string, expected?: string | null, name?: string) => (
    <>
      <input type="hidden" name="agentId" value={id} />
      <input type="hidden" name="op" value={op} />
      <input type="hidden" name="target" value={target} />
      <input type="hidden" name="expected" value={expected ?? ''} />
      {name && <input type="hidden" name="name" value={name} />}
    </>
  );
  const tags = versions.flatMap((v) => v.tags.map((name) => ({ name, version: v })));
  return (
    <section>
      <h2>Manage v{right.version}</h2>
      <form action={updateVersionRef}>
        {hidden('create', right.id)}
        <label>
          New tag{' '}
          <input
            name="name"
            required
            maxLength={64}
            pattern={String.raw`[a-zA-Z0-9][a-zA-Z0-9._\/\-]{0,63}`}
          />
        </label>
        <Button variant="outline">Create tag</Button>
      </form>
      {tags.map(({ name, version }) =>
        version.id === right.id ? (
          <form key={name} action={updateVersionRef}>
            {hidden('remove', right.id, right.id, name)}
            <Button variant="outline">
              Remove {name} from v{right.version}
            </Button>
          </form>
        ) : (
          <details key={name}>
            <summary>Move {name}</summary>
            <form action={updateVersionRef}>
              {hidden('move', right.id, version.id, name)}
              <Button variant="outline">
                Move {name} from v{version.version} to v{right.version}
              </Button>
            </form>
          </details>
        ),
      )}
      {pin !== right.id && (
        <form action={updateVersionRef}>
          {hidden('pin', right.id, pin)}
          <Button>Pin running agent to v{right.version}</Button>
        </form>
      )}
      {pin && (
        <form action={updateVersionRef}>
          {hidden('follow', latest.id, pin)}
          <Button variant="outline">Follow latest (v{latest.version})</Button>
        </form>
      )}
    </section>
  );
}
