import { notFound } from 'next/navigation';

import { AgentOverview } from '@/app/agent-overview';
import { AgentRefresh } from '@/app/agent-refresh';
import { agentRoutines } from '@/app/agent-routines';
import { AgentSetupPanel } from '@/app/agent-setup-panel';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { ProposalReview } from '@/app/proposal-review';
import { SchedulesWorkbench } from '@/app/schedules-workbench';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { getRoutineInput } from '@/lib/server/ability-queries';
import {
  getAgent,
  getAgentKey,
  getAgentSetup,
  getAgentUsage,
  getRunningVersion,
} from '@/lib/server/agent-queries';
import { listAgentReviews } from '@/lib/server/approval-queries';
import { countFailedDocuments } from '@/lib/server/knowledge-queries';

/** Today: what needs the administrator, what the agent is doing and what comes next. */
export default async function AgentTodayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await getAgent(id);
  if (!view) notFound();
  const { agent, current, globalPaused } = view;
  const now = new Date();
  const [
    { mailbox, emailConfigured, routines },
    setup,
    key,
    usage,
    runningVersion,
    reviews,
    failedKnowledge,
  ] = await Promise.all([
    getRoutineInput(view, now),
    getAgentSetup(id),
    getAgentKey(id),
    getAgentUsage(id),
    getRunningVersion(id),
    listAgentReviews(id),
    countFailedDocuments(id),
  ]);
  return (
    <Clock now={now.toISOString()}>
      <AgentOverview
        id={id}
        name={agent.name}
        setup={
          setup?.settingUp && (
            <AgentSetupPanel
              agentId={id}
              agentName={agent.name}
              setup={setup.setup}
              emailConfigured={emailConfigured}
              emailAddress={mailbox?.enabled ? mailbox.address : undefined}
              liveBlocker={setup.liveBlocker}
            />
          )
        }
        lifecycle={agent.lifecycle}
        globalPaused={globalPaused}
        version={current.version}
        runningVersion={runningVersion}
        worked={usage.worked}
        recentFailures={usage.recentFailures}
        pendingApprovals={reviews.filter(({ status }) => status === 'pending').length}
        usage={usage.usage}
        budgets={agent.budgets}
        keySource={key.keySource}
        xAccount={routines.xAccount}
        routines={agentRoutines(routines)}
        board={routines.board}
        failedKnowledge={failedKnowledge}
      />
      <section id="needs-you">
        <ProposalReview
          agentId={id}
          reviews={reviews}
          lifecycle={agent.lifecycle}
          globalPaused={globalPaused}
        />
      </section>
      <section id="reminders">
        <SchedulesWorkbench
          agentId={id}
          agentName={agent.name}
          timeZone={agentTimeZone(current.config)}
          schedules={routines.board.schedules}
          lifecycle={agent.lifecycle}
        />
      </section>
      <AgentRefresh id={id} lifecycle={agent.lifecycle} />
      <OpenTarget />
    </Clock>
  );
}
