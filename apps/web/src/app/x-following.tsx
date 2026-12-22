import Link from 'next/link';

import { ExternalLink } from '@/components/external-link';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { RoutineSetting } from '@/lib/runtime/routines/settings';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { followingList } from '@/lib/server/following';

export function FollowingFields({
  settings,
  permissions,
}: {
  settings: RoutineSetting;
  permissions?: ReadonlySet<string>;
}) {
  const s = settings.following ?? followingSettings.parse({});
  // Before the first choice both are on, so switching the activity on is enough.
  const either = permissions?.has('x.follow') || permissions?.has('x.unfollow');
  return (
    <>
      <div className="check-list">
        {(
          [
            ['suggestFollows', 'x.follow', 'Suggest accounts to follow'],
            ['suggestUnfollows', 'x.unfollow', 'Suggest accounts to unfollow'],
          ] as const
        ).map(([name, type, label]) => (
          <label key={name}>
            <input type="checkbox" name={name} defaultChecked={!either || permissions?.has(type)} />
            {label}
          </label>
        ))}
      </div>
      {(
        [
          ['strategy', 'Who to follow'],
          ['cleanup', 'Who to unfollow'],
        ] as const
      ).map(([key, label]) => (
        <Field key={key}>
          <FieldLabel htmlFor={'following-' + key}>{label}</FieldLabel>
          <Textarea
            id={'following-' + key}
            className="writing-area"
            name={key}
            defaultValue={s[key]}
            maxLength={12000}
          />
        </Field>
      ))}
      <details className="form-disclosure">
        <summary>Accounts and limits</summary>
        <div className="form-disclosure-body grid gap-4 sm:grid-cols-2">
          {(
            [
              ['consider', 'Accounts to look at first'],
              ['pins', 'Accounts to always keep'],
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
              ['target', 'Trim the list back to'],
              ['cap', 'Never follow more than'],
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
      </details>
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
              ? 'The first check has not run yet.'
              : 'Off'}
        </p>
      </div>
      <p>
        Trims back to {target} · never more than {cap}
      </p>
      {summary.protected_count > target && <p>Protected accounts alone are more than that.</p>}
      <Link
        scroll={false}
        className="person-source-link"
        href={`/agents/${agentId}?tab=x-channel#following-strategy`}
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
