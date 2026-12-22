import Link from 'next/link';

import { FileClock } from 'lucide-react';

import { agentLinks } from '@/lib/agent-links';

export function DraftPendingNotice({
  agentId,
  held,
  draftVersion,
  runningVersion,
}: {
  agentId: string;
  held: boolean;
  draftVersion: number;
  runningVersion?: number;
}) {
  if (!held || !runningVersion || draftVersion <= runningVersion) return null;
  return (
    <div className="workspace-notice" role="status">
      <FileClock size={16} aria-hidden="true" />
      <p>
        Draft v{draftVersion} from an API client is waiting. The agent still runs v{runningVersion}.
        Your next save here builds on the draft and activates it.{' '}
        <Link href={agentLinks.versions(agentId)} prefetch={false}>
          Review in Versions
        </Link>
      </p>
    </div>
  );
}
