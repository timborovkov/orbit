import { Suspense } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentRefresh } from '@/app/agent-refresh';
import { agentRoutines } from '@/app/agent-routines';
import { BrowserSettings } from '@/app/browser-settings';
import { EmailChannel } from '@/app/email-channel';
import { LoadingStatus } from '@/app/loading-status';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { ConsentSettings, ReviewSettings } from '@/app/policy-settings';
import { ResearchAccess } from '@/app/research-access';
import { McpPicker } from '@/app/resource-pickers';
import { RoutineWorkbench } from '@/app/routine-workbench';
import { TregAccess } from '@/app/treg-access';
import { XChannel } from '@/app/x-channel';
import { channelGrantOptions } from '@/lib/runtime/channels/registry';
import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import {
  getRoutineInput,
  getTregAccess,
  listAgentMcpSelections,
  listConsents,
} from '@/lib/server/ability-queries';
import { type AgentView, getAgent } from '@/lib/server/agent-queries';
import { listAgentReviews } from '@/lib/server/approval-queries';
import { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { getWebResearchAccess } from '@/lib/server/research-queries';

/** The activities of the agent and the accounts they use. */
async function Channels({ view, xConnection }: { view: AgentView; xConnection?: string }) {
  const { agent, current } = view;
  const id = agent.id;
  const now = new Date();
  const [{ mailbox, emailConfigured, routines: input }, reviews] = await Promise.all([
    getRoutineInput(
      view,
      now,
      z.enum(['connected', 'cancelled', 'failed']).safeParse(xConnection).data,
    ),
    listAgentReviews(id),
  ]);
  const routines = agentRoutines(input);
  return (
    <Clock now={now.toISOString()}>
      <RoutineWorkbench
        {...input}
        agentId={id}
        agentName={agent.name}
        version={current.version}
        routines={routines}
        renderedAt={now.toISOString()}
        drafts={reviews
          .filter(({ status }) => status === 'pending')
          .map(({ id: draftId, actionType, draft, followingAccount, createdAt }) => ({
            id: draftId,
            actionType,
            draft:
              draft ??
              (followingAccount &&
                `${actionType === 'x.follow' ? 'Follow' : 'Unfollow'} @${followingAccount}`),
            createdAt,
          }))}
      />
      <section id="email">
        <EmailChannel
          agentId={id}
          agentName={agent.name}
          mailbox={mailbox}
          configured={emailConfigured}
          routines={routines.filter(({ routine }) => routine.id === EMAIL_REPLY_ROUTINE)}
        />
      </section>
      <section id="x">
        <XChannel
          agentId={id}
          agentName={agent.name}
          xAccount={input.xAccount}
          routines={routines.filter(({ routine }) => routine.id !== EMAIL_REPLY_ROUTINE)}
        />
      </section>
      <OpenTarget />
    </Clock>
  );
}

/** What it asks about, whom it may write to and which outside tools it has. */
async function Access({ view: { agent, current } }: { view: AgentView }) {
  const id = agent.id;
  const approvals = current.approvalSettings ?? agent;
  const [consents, recipientSettings, research, { items: connections }, selections, treg] =
    await Promise.all([
      listConsents(id),
      getIntroductionRecipientSettings(id),
      getWebResearchAccess(id),
      listMcpConnections(),
      listAgentMcpSelections(id),
      getTregAccess(id, agent.enabledTools),
    ]);
  const mcpConnections = connections.map((connection) => ({
    id: connection.id,
    name: connection.name,
    url: connection.url,
    transport: connection.transport,
    revision: connection.updatedAt.toISOString(),
    readOnlyTools:
      connection.toolAllowlist?.filter((tool) => tool.readOnly).map((tool) => tool.name) ?? [],
  }));
  return (
    <>
      <section id="approvals">
        <ReviewSettings
          tregWrites={treg.grants
            .filter((grant) => grant.effect === 'write')
            .map((grant) => ({ type: grant.id, label: grant.title }))}
          agentId={id}
          configurationVersion={current.version}
          approvalTools={approvals.approvalTools}
          approvalExpiresAfterHours={approvals.approvalExpiresAfterHours}
          approvalSpendCents={approvals.approvalSpendCents}
          channelActions={channelGrantOptions()}
        />
      </section>
      <section id="research">
        <ResearchAccess key={id} agentId={id} {...research} />
      </section>
      <section id="people">
        <ConsentSettings
          agentId={id}
          consentRequiredTools={agent.consentRequiredTools}
          consents={consents}
          recipientSettings={recipientSettings}
          enabledTools={agent.enabledTools}
        />
      </section>
      <section id="tools">
        <McpPicker
          key={mcpConnections.map((item) => `${item.id}:${item.revision}`).join(',')}
          agentId={id}
          connections={mcpConnections}
          selections={selections}
        />
      </section>
      <section id="lookups">
        <TregAccess
          activity={treg.activity}
          grants={treg.grants}
          caps={{ day: agent.tregDailyCents, month: agent.tregMonthlyCents }}
          revision={agent.toolAccessRevision}
          agentId={id}
          enabledTools={agent.enabledTools}
          keySource={treg.keySource}
        />
      </section>
      <OpenTarget />
    </>
  );
}

/** Everything the agent may do, by the place where it does it. */
export default async function AgentAbilitiesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ xConnection?: string }>;
}) {
  const [{ id }, { xConnection }] = await Promise.all([params, searchParams]);
  const view = await getAgent(id);
  if (!view) notFound();
  return (
    <div className="ability-list">
      <Suspense fallback={<LoadingStatus>Loading what it does…</LoadingStatus>}>
        <Channels view={view} xConnection={xConnection} />
      </Suspense>
      <section id="browser" className="channel-page">
        <Suspense fallback={<LoadingStatus>Loading browser settings…</LoadingStatus>}>
          <BrowserSettings agentId={id} />
          <OpenTarget />
        </Suspense>
      </section>
      <Suspense fallback={<LoadingStatus>Loading what it may use…</LoadingStatus>}>
        <Access view={view} />
      </Suspense>
      <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
    </div>
  );
}
