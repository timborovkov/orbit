import Link from 'next/link';

import { z } from 'zod';

import { ActivityFeed } from '@/app/activity-feed';
import { Clock } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { agentLinks } from '@/lib/agent-links';
import { getSentFeed } from '@/lib/server/activity-queries';

/** Everything that went out, and what became of it. */
export default async function AgentSentPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const { items, more } = await getSentFeed(id, page);
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      {items.length > 0 ? (
        <ActivityFeed items={items} label="What it sent" />
      ) : (
        <div className="group-surface">
          <EmptyState>Nothing was sent yet.</EmptyState>
        </div>
      )}
      {(page > 1 || more) && (
        <nav className="feed-pages" aria-label="Pages">
          {page > 1 && <Link href={agentLinks.sent(id, page - 1)}>Newer</Link>}
          {more && <Link href={agentLinks.sent(id, page + 1)}>Earlier</Link>}
        </nav>
      )}
    </Clock>
  );
}
