import type { ReactNode } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { ArchivedNotice } from '@/app/agent-archive';
import { AgentHeader } from '@/app/agent-header';
import { AgentSetupStrip } from '@/app/agent-setup-strip';
import { AgentTabs } from '@/app/agent-tabs';
import { DraftPendingNotice } from '@/app/draft-pending-notice';
import { getAgentHeader } from '@/lib/server/agent-queries';

/** The frame around every page of an agent: who it is, what state it is in and where to go. */
export default async function AgentLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const agent = await getAgentHeader(id);
  if (!agent) notFound();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <AgentHeader
        id={id}
        name={agent.name}
        pictureKey={agent.pictureKey}
        lifecycle={agent.lifecycle}
        archived={agent.archivedAt !== null}
      />
      <AgentTabs
        agentId={id}
        pendingApprovals={agent.pendingApprovals}
        hasConversations={agent.hasConversations}
      />
      {agent.archivedAt && <ArchivedNotice agentId={id} name={agent.name} />}
      <DraftPendingNotice
        agentId={id}
        held={agent.draftHold}
        draftVersion={agent.version}
        runningVersion={agent.runningVersion}
      />
      {agent.setup && <AgentSetupStrip agentId={id} setup={agent.setup} />}
      {children}
    </main>
  );
}
