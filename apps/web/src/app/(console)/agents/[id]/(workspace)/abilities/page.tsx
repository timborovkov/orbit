import { Suspense } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentRefresh } from '@/app/agent-refresh';
import { agentRoutines } from '@/app/agent-routines';
import { BrowserPlace } from '@/app/browser-settings';
import { EmailPlace } from '@/app/email-channel';
import { LoadingStatus } from '@/app/loading-status';
import { McpPlace } from '@/app/mcp-access';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { PeoplePlace } from '@/app/people-access';
import { ResearchPlace } from '@/app/research-access';
import { LookupsPlace } from '@/app/treg-lookups';
import { XPlace } from '@/app/x-channel';
import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import {
  getRoutineInput,
  getTregAccess,
  listAgentMcpSelections,
  listConsents,
} from '@/lib/server/ability-queries';
import { type AgentView, getAgent } from '@/lib/server/agent-queries';
import { listAgentReviews } from '@/lib/server/approval-queries';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';
import { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { getWebResearchAccess } from '@/lib/server/research-queries';

/** Every place in one go, so none of them moves the others as it arrives. */
async function Places({ view, xConnection }: { view: AgentView; xConnection?: string }) {
  const { agent, current, workspaceApprovalTools } = view;
  const id = agent.id;
  const now = new Date();
  const [
    { mailbox, emailConfigured, routines: input },
    reviews,
    browser,
    consents,
    recipient,
    research,
    { items: connections },
    selections,
    treg,
  ] = await Promise.all([
    getRoutineInput(
      view,
      now,
      z.enum(['connected', 'cancelled', 'failed']).safeParse(xConnection).data,
    ),
    listAgentReviews(id),
    getBrowserWorkspace(id),
    listConsents(id),
    getIntroductionRecipientSettings(id),
    getWebResearchAccess(id),
    listMcpConnections(),
    listAgentMcpSelections(id),
    getTregAccess(id, agent.enabledTools),
  ]);
  const rows = {
    ...input,
    agentId: id,
    agentName: agent.name,
    version: current.version,
    drafts: reviews
      .filter(({ status }) => status === 'pending')
      .map(({ id: draftId, actionType, draft, followingAccount, createdAt }) => ({
        id: draftId,
        actionType,
        draft:
          draft ??
          (followingAccount &&
            `${actionType === 'x.follow' ? 'Follow' : 'Unfollow'} @${followingAccount}`),
        createdAt,
      })),
  };
  const [email, x] = [true, false].map((mail) =>
    agentRoutines(input).filter(({ routine }) => (routine.id === EMAIL_REPLY_ROUTINE) === mail),
  );
  const asking = { asksFirst: input.approvalTools, workspaceAsksFirst: workspaceApprovalTools };
  return (
    <Clock now={now.toISOString()}>
      <XPlace {...rows} routines={x} />
      <EmailPlace {...rows} routines={email} mailbox={mailbox} configured={emailConfigured} />
      <BrowserPlace agentId={id} browser={browser} {...asking} />
      <ResearchPlace agentId={id} {...research} />
      <PeoplePlace
        agentId={id}
        consents={consents}
        recipient={recipient}
        enabledTools={agent.enabledTools}
        consentRequiredTools={agent.consentRequiredTools}
      />
      <McpPlace
        agentId={id}
        connections={connections.map(
          ({ id: connectionId, name, url, updatedAt, toolAllowlist }) => ({
            id: connectionId,
            name,
            url,
            revision: updatedAt.toISOString(),
            readOnlyTools:
              toolAllowlist?.filter((tool) => tool.readOnly).map((tool) => tool.name) ?? [],
          }),
        )}
        selections={selections}
      />
      <LookupsPlace
        agentId={id}
        activity={treg.activity}
        grants={treg.grants}
        caps={{ day: agent.tregDailyCents, month: agent.tregMonthlyCents }}
        revision={agent.toolAccessRevision}
        enabledTools={agent.enabledTools}
        keySource={treg.keySource}
        {...asking}
      />
      <OpenTarget />
    </Clock>
  );
}

/** Everything the agent may do, by the place where it does it, and whether it asks first. */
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
    <div className="abilities">
      <Suspense fallback={<LoadingStatus>Loading what it does…</LoadingStatus>}>
        <Places view={view} xConnection={xConnection} />
      </Suspense>
      <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
    </div>
  );
}
