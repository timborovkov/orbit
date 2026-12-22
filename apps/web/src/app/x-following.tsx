import Link from 'next/link';

import { SubpageHeading } from '@/app/subpage-heading';
import { EmptyState } from '@/components/empty-state';
import { ExternalLink } from '@/components/external-link';
import { agentLinks } from '@/lib/agent-links';
import type { RoutineSetting } from '@/lib/runtime/routines/settings';
import { followingSettings } from '@/lib/runtime/x/following/settings';
import { followingList } from '@/lib/server/following';

const days = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const day = (value: string) => days.format(new Date(value));

/** The accounts an agent follows on X, with its reason for each one it chose. */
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
  const href = (p: number) => agentLinks.following(agentId, p);
  return (
    <div className="activity-page">
      <SubpageHeading
        parent={{ href: agentLinks.activity(agentId), label: 'Activity' }}
        title={`Accounts ${username ? `@${username}` : 'it'} follows`}
      >
        {summary.synced_at ? `${summary.count} accounts. ` : ''}It trims back to {target} and never
        follows more than {cap}.{' '}
        {summary.protected_count > target && 'Protected accounts alone are more than that. '}
        <Link className="person-source-link" href={agentLinks.ability(agentId, 'x.following')}>
          Change this
        </Link>
      </SubpageHeading>
      <div className="group-surface">
        {items.length > 0 ? (
          <ul className="record-list" role="list">
            {items.map((item) => (
              <li key={item.target_id}>
                <div className="record-line">
                  <ExternalLink
                    className="record-title"
                    href={`https://x.com/i/user/${item.target_id}`}
                  >
                    @{item.username}
                  </ExternalLink>
                  <span className="muted">
                    {[
                      item.managed ? 'Followed by the agent' : 'Followed by hand',
                      item.pinned && 'never unfollowed',
                      item.state === 'pending' && 'request pending',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <span className="record-end muted">
                    {item.followed_at && day(item.followed_at)}
                  </span>
                </div>
                {item.reason && <p className="muted">{item.reason}</p>}
                {item.reviewed_at && (
                  <p className="muted">Looked at again {day(item.reviewed_at)}</p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState>
            {summary.synced_at ? 'It follows nobody yet.' : 'Orbit has not read this list yet.'}
          </EmptyState>
        )}
      </div>
      {(page > 1 || page * 50 < summary.count) && (
        <nav className="feed-pages" aria-label="Pages">
          {page > 1 && <Link href={href(page - 1)}>Previous</Link>}
          {page * 50 < summary.count && <Link href={href(page + 1)}>Next</Link>}
        </nav>
      )}
    </div>
  );
}
