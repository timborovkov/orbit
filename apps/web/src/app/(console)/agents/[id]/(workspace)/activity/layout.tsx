import type { ReactNode } from 'react';

import { notFound } from 'next/navigation';

import { AgentRefresh } from '@/app/agent-refresh';
import { SegmentLinks } from '@/components/segment';
import { agentLinks } from '@/lib/agent-links';
import { getAgent } from '@/lib/server/agent-queries';

export default async function AgentActivityLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const { id } = await params;
  const view = await getAgent(id);
  if (!view) notFound();
  return (
    <>
      <SegmentLinks
        label="Kinds of activity"
        items={[
          { href: agentLinks.activity(id), label: 'What it did' },
          { href: agentLinks.browser(id), label: 'Browser' },
          { href: agentLinks.following(id), label: 'Following' },
          { href: agentLinks.history(id), label: 'Older work' },
        ]}
      />
      {children}
      <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
    </>
  );
}
