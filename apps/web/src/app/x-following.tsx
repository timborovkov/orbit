import Link from 'next/link';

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
    <section className="access-workbench">
      <h2>Following{username && ' · @' + username}</h2>
      <p>
        {summary.synced_at
          ? summary.count + ' accounts'
          : settings.enabled
            ? 'Awaiting sync'
            : 'Following routine disabled'}{' '}
        · Target {target} · Cap {cap}
      </p>
      {summary.protected_count > target && (
        <p>Protected accounts alone exceed the cleanup target.</p>
      )}
      <Link href={'/agents/' + agentId + '?tab=routines'}>Following settings</Link>
      <ul className="policy-records">
        {items.map((item) => (
          <li key={item.target_id}>
            <strong>
              <a href={'https://x.com/i/user/' + item.target_id}>@{item.username}</a>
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
      <nav aria-label="Following pages">
        {page > 1 && <Link href={href(page - 1)}>Previous</Link>}{' '}
        {page * 50 < summary.count && <Link href={href(page + 1)}>Next</Link>}
      </nav>
    </section>
  );
}
