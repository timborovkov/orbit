import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { MemoryList } from '@/app/memory-list';
import { Clock } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { PageHeading } from '@/components/page-heading';
import { Button } from '@/components/ui/button';
import { agentLinks } from '@/lib/agent-links';
import { getAgent } from '@/lib/server/agent-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';

/** What the agent has learned while it worked. */
export default async function AgentMemoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const [view, { rows, hasMore }] = await Promise.all([getAgent(id), listAgentMemories(id, page)]);
  if (!view) notFound();
  const now = new Date().toISOString();
  return (
    <div className="reading-column">
      <PageHeading
        level="h2"
        title={`What ${view.agent.name} has learned`}
        trail={[{ href: agentLinks.brief(id), label: 'Brief' }]}
        action={
          <Link className="text-action" href={agentLinks.settings(id, 'memory')}>
            How long it remembers
          </Link>
        }
      />
      <div className="group-surface">
        {rows.length ? (
          <Clock now={now}>
            <MemoryList
              agentId={id}
              today={now.slice(0, 10)}
              items={rows.map((row) => ({
                ...row,
                learnedAt: row.learnedAt.toISOString(),
                correctedAt: row.correctedAt?.toISOString() ?? null,
              }))}
            />
          </Clock>
        ) : (
          <EmptyState>
            {page === 1
              ? 'Nothing yet. What it learns while it works appears here.'
              : 'Nothing more on this page.'}
          </EmptyState>
        )}
      </div>
      {(page > 1 || hasMore) && (
        <nav className="page-steps" aria-label="Memory pages">
          {page > 1 && (
            <Button asChild variant="outline">
              <Link href={agentLinks.memory(id, page - 1)}>Newer</Link>
            </Button>
          )}
          {hasMore && (
            <Button asChild variant="outline">
              <Link href={agentLinks.memory(id, page + 1)}>Older</Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}
