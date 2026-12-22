import { z } from 'zod';

import { ApprovalsInbox } from '@/app/approvals-inbox';
import { Clock } from '@/app/moment';
import { SendingNotice } from '@/app/sending-notice';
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
  const agentId = z.uuid().safeParse(params.agent).data;
  const runId = z.uuid().safeParse(params.run).data;
  const { team, items, pendingCount, globalPaused } = await getApprovalsInbox(agentId, runId);
  const now = new Date().toISOString();
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <PageHeading title="Approvals" />
      <Clock now={now}>
        {globalPaused && pendingCount > 0 && <SendingNotice />}
        <ApprovalsInbox
          key={`${agentId ?? ''}:${runId ?? ''}`}
          items={items}
          pendingCount={pendingCount}
          globalPaused={globalPaused}
          agents={team}
          agentId={agentId}
          runId={runId}
        />
      </Clock>
    </main>
  );
}
