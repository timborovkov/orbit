import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { ActivityFeed } from '@/app/activity-feed';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { EmptyState } from '@/components/empty-state';
import { agentLinks } from '@/lib/agent-links';
import { getActivityFeed } from '@/lib/server/activity-queries';
import { getAgent } from '@/lib/server/agent-queries';

/** One page of an agent's log, whole or only its conversations. */
export async function ActivityLog({
  agentId,
  before: requested,
  conversations = false,
}: {
  agentId: string;
  before?: string;
  conversations?: boolean;
}) {
  const before = z.coerce.number().int().positive().safeParse(requested).data;
  const view = await getAgent(agentId);
  if (!view) notFound();
  const feed = await getActivityFeed(view.agent, { before, conversations });
  const { name } = view.agent;
  const page = conversations ? agentLinks.activityConversations : agentLinks.activity;
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      {feed.preview && (
        <p className="feed-now" role="status">
          <strong>Writing now</strong> {feed.preview}
        </p>
      )}
      {feed.items.length > 0 ? (
        <ActivityFeed items={feed.items} label={`What ${name} did`} />
      ) : (
        <div className="group-surface">
          <EmptyState>
            {before
              ? 'Nothing before this.'
              : conversations
                ? `Nobody has written to ${name} yet.`
                : `Nothing yet. This fills up once ${name} works.`}
          </EmptyState>
        </div>
      )}
      {(before ?? feed.older) !== undefined && (
        <nav className="feed-pages" aria-label="Pages">
          {before && <Link href={page(agentId)}>Newest</Link>}
          {feed.older !== undefined && (
            <Link href={page(agentId, { before: feed.older })}>Earlier</Link>
          )}
        </nav>
      )}
      <OpenTarget />
    </Clock>
  );
}
