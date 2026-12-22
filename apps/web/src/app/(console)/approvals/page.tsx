import Link from 'next/link';

import { z } from 'zod';

import { ApprovalsFilter } from '@/app/approvals-filter';
import { ApprovalsInbox } from '@/app/approvals-inbox';
import { PageHeading } from '@/components/page-heading';
import { requireAdmin } from '@/lib/auth';
import { getApprovalsInbox } from '@/lib/server/approval-queries';

export const dynamic = 'force-dynamic';

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string; run?: string }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const filter = z.uuid().safeParse(params.agent);
  const run = z.uuid().safeParse(params.run);
  const filterAgentId = filter.success ? filter.data : undefined;
  const filterRunId = run.success ? run.data : undefined;
  const { team, items, pendingCount, globalPaused, agentStates } = await getApprovalsInbox(
    filterAgentId,
    filterRunId,
  );
  const renderedAt = new Date().toISOString();
  const pending = items.filter((item) => item.status === 'pending');
  const resolved = items.filter((item) => item.status !== 'pending');

  return (
    <main
      id="main"
      tabIndex={-1}
      className="workspace-main approvals-dashboard"
      data-testid="approvals-page"
    >
      <PageHeading
        title="Approvals"
        action={
          <span className="runtime-status" aria-live="polite">
            {pendingCount} waiting
          </span>
        }
      />

      <ApprovalsFilter
        agents={team}
        filterAgentId={filterAgentId ?? null}
        filterRunId={filterRunId}
      />
      {resolved.length > 0 && (
        <a className="person-source-link decision-history-link" href="#approval-history-title">
          Earlier decisions ({resolved.length})
        </a>
      )}
      {filterRunId && (
        <p className="muted">
          Showing requests from one piece of work.{' '}
          <Link href={filterAgentId ? `/approvals?agent=${filterAgentId}` : '/approvals'}>
            Show all
          </Link>
        </p>
      )}
      <ApprovalsInbox
        key={`${filterAgentId ?? ''}:${filterRunId ?? ''}`}
        pending={pending}
        resolved={resolved}
        renderedAt={renderedAt}
        globalPaused={globalPaused}
        agentStates={agentStates}
      />
    </main>
  );
}
