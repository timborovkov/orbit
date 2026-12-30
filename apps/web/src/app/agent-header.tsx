import Link from 'next/link';

import { MessageSquare } from 'lucide-react';

import { AgentAvatar } from '@/app/agent-avatar';
import { AgentStatusMenu } from '@/app/agent-status-menu';
import { Button } from '@/components/ui/button';
import { agentLinks } from '@/lib/agent-links';
import type { LifecycleState } from '@/lib/lifecycle';

/** Who this is, what it may do right now, and the two ways to talk to it. */
export function AgentHeader({
  id,
  name,
  pictureKey,
  lifecycle,
  archived,
}: {
  id: string;
  name: string;
  pictureKey: string | null;
  lifecycle: LifecycleState;
  archived: boolean;
}) {
  return (
    <header className="agent-header">
      <AgentAvatar id={id} name={name} pictureKey={pictureKey} className="agent-monogram" />
      <h1>{name}</h1>
      {archived ? (
        <span className="lifecycle-pill">Archived</span>
      ) : (
        <>
          <AgentStatusMenu agentId={id} name={name} lifecycle={lifecycle} />
          <div className="agent-header-actions">
            <Button asChild variant="outline">
              <Link href={agentLinks.tryOut(id)}>Try it out</Link>
            </Button>
            <Button asChild>
              <Link href={agentLinks.chat(id)}>
                <MessageSquare size={16} aria-hidden="true" />
                <span>
                  Message<span className="agent-header-name"> {name}</span>
                </span>
              </Link>
            </Button>
          </div>
        </>
      )}
    </header>
  );
}
