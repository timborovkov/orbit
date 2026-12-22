import { z } from 'zod';

import { HistoryWorkbench } from '@/app/history-workbench';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { SubpageHeading } from '@/app/subpage-heading';
import { agentLinks } from '@/lib/agent-links';
import { ACTIVE_CRAWL_STATES, type CrawlStatus } from '@/lib/research';
import { listFollowUpEvents } from '@/lib/server/activity-queries';
import { getWebResearchActivity } from '@/lib/server/research-queries';
import { listAgentRuns } from '@/lib/server/run-queries';
import { versionSummaries } from '@/lib/server/version-refs';

const activeCrawlStates = new Set<CrawlStatus>(ACTIVE_CRAWL_STATES);

export default async function AgentHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ run?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const focusRunId = z.uuid().safeParse(search.run).data;
  const [history, versions, followUps] = await Promise.all([
    listAgentRuns(id, focusRunId),
    versionSummaries(id),
    listFollowUpEvents(id),
  ]);
  const webResearch = await getWebResearchActivity(
    id,
    history.map((run) => run.id),
  );
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <SubpageHeading
        parent={{ href: agentLinks.activity(id), label: 'Activity' }}
        title="Older work"
      />
      <HistoryWorkbench
        key={focusRunId ?? 'history'}
        agentId={id}
        history={history}
        versions={versions}
        followUps={followUps}
        webResearch={webResearch}
        focusRunId={focusRunId}
      />
      <PendingRunRefresh
        active={webResearch.crawls.some((crawl) => activeCrawlStates.has(crawl.status))}
      />
      <OpenTarget />
    </Clock>
  );
}
