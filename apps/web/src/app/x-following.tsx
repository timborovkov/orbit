import Link from 'next/link';

import { ExternalLink } from '@/components/external-link';
import type { RoutineSetting } from '@/lib/runtime/routines/settings';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { followingList } from '@/lib/server/following';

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
        href={`/agents/${agentId}?tab=routines&routine=x.following`}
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
