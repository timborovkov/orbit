import type { ReactNode } from 'react';

import { notFound } from 'next/navigation';

import { AgentRefresh } from '@/app/agent-refresh';
import { Group } from '@/components/group';
import { SegmentLinks } from '@/components/segment';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import { getActivityExtras } from '@/lib/server/activity-queries';
import { getAgent } from '@/lib/server/agent-queries';

export default async function AgentActivityLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: ReactNode;
}) {
  const { id } = await params;
  const [view, extras] = await Promise.all([getAgent(id), getActivityExtras(id)]);
  if (!view) notFound();
  return (
    <div className="activity-page">
      <SegmentLinks
        label="Show"
        items={[
          { href: agentLinks.activity(id), label: 'Everything' },
          { href: agentLinks.sent(id), label: 'Sent' },
          { href: agentLinks.activityConversations(id), label: 'Conversations' },
          { href: agentLinks.browser(id), label: 'Browser' },
        ]}
      />
      {children}
      {(extras.older || extras.follows) && (
        <Group title="More">
          {extras.follows && (
            <SettingRow label="Accounts it follows on X" href={agentLinks.following(id)} />
          )}
          {extras.older && (
            <SettingRow
              label="Older work"
              value="From before this log"
              href={agentLinks.history(id)}
            />
          )}
        </Group>
      )}
      <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
    </div>
  );
}
