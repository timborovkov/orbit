import Link from 'next/link';

import { ExternalLink } from '@/components/external-link';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { RoutineSetting } from '@/lib/runtime/routines/settings';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { followingList } from '@/lib/server/following';

export function FollowingFields({ settings }: { settings: RoutineSetting }) {
  const s = settings.following ?? followingSettings.parse({});
  return (
    <>
      {(
        [
          ['strategy', 'Following strategy'],
          ['cleanup', 'Cleanup instructions'],
        ] as const
      ).map(([key, label]) => (
        <Field key={key}>
          <FieldLabel htmlFor={'following-' + key}>{label}</FieldLabel>
          <Textarea id={'following-' + key} name={key} defaultValue={s[key]} maxLength={12000} />
        </Field>
      ))}
      <div className="grid gap-4 sm:grid-cols-2">
        {(
          [
            ['consider', 'Handles to consider'],
            ['pins', 'Pinned handles'],
          ] as const
        ).map(([key, label]) => (
          <Field key={key}>
            <FieldLabel htmlFor={'following-' + key}>{label}</FieldLabel>
            <Textarea
              id={'following-' + key}
              name={key}
              defaultValue={s[key].join('\n')}
              placeholder="@handle"
            />
          </Field>
        ))}
        {(
          [
            ['target', 'Cleanup target'],
            ['cap', 'Hard cap'],
          ] as const
        ).map(([key, label]) => (
          <Field key={key}>
            <FieldLabel htmlFor={'following-' + key}>{label}</FieldLabel>
            <Input
              type="number"
              id={'following-' + key}
              name={key}
              min={1}
              max={100000}
              required
              defaultValue={s[key]}
            />
          </Field>
        ))}
      </div>
    </>
  );
}
export async function FollowingList({
  agentId,
  page,
  username,
  settings,
}: {
  agentId: string;
  page: number;
  username?: string;
  settings: RoutineSetting;
}) {
  const { summary, items } = await followingList(agentId, page);
  const { target, cap } = settings.following ?? followingSettings.parse({});
  const href = (p: number) => '/agents/' + agentId + '?tab=following&followingPage=' + p;
  return (
    <section className="access-workbench space-y-4" aria-labelledby="following-heading">
      <div className="editor-section-heading">
        <h2 id="following-heading">Following{username && ' · @' + username}</h2>
        <p className="muted">
          {summary.synced_at
            ? summary.count + ' accounts'
            : settings.enabled
              ? 'Awaiting sync'
              : 'Following routine disabled'}
        </p>
      </div>
      <p>
        Cleanup target {target} · Hard cap {cap}
      </p>
      {summary.protected_count > target && (
        <p>Protected accounts alone exceed the cleanup target.</p>
      )}
      <Link
        scroll={false}
        className="person-source-link"
        href={`/agents/${agentId}?tab=routines#following-strategy`}
      >
        Following settings
      </Link>
      {items.length > 0 && (
        <ul className="policy-records">
          {items.map((item) => (
            <li key={item.target_id}>
              <strong>
                <ExternalLink
                  className="person-source-link"
                  href={'https://x.com/i/user/' + item.target_id}
                >
                  @{item.username}
                </ExternalLink>
              </strong>
              <p>
                {item.managed ? 'Agent-managed' : 'External'}
                {item.pinned ? ' · Pinned' : ''}
                {item.state === 'pending' ? ' · Request pending' : ''}
              </p>
              {item.reason && <p>{item.reason}</p>}
              <p>
                Followed{' '}
                {item.followed_at
                  ? new Date(item.followed_at).toLocaleDateString('en-GB', { timeZone: 'UTC' })
                  : 'date unknown'}{' '}
                ·{' '}
                {item.reviewed_at
                  ? 'Reviewed ' +
                    new Date(item.reviewed_at).toLocaleDateString('en-GB', { timeZone: 'UTC' })
                  : 'No review recorded'}
              </p>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || page * 50 < summary.count) && (
        <nav className="flex flex-wrap gap-4" aria-label="Following pages">
          {page > 1 && <Link href={href(page - 1)}>Previous</Link>}{' '}
          {page * 50 < summary.count && <Link href={href(page + 1)}>Next</Link>}
        </nav>
      )}
    </section>
  );
}
