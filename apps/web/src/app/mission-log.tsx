import Link from 'next/link';

import { SessionLog } from '@/app/session-log';
import { agentLinks } from '@/lib/agent-links';
import type { SessionView } from '@/lib/server/session-queries';

/** What reached the agent and what it did about it, a page at a time. */
export function MissionLog({
  agentId,
  agentName,
  mission,
  before,
}: {
  agentId: string;
  agentName: string;
  mission: SessionView | null;
  /** Set while an earlier page is shown, which ends before this entry. */
  before?: number;
}) {
  const empty = !mission || (!mission.entries.length && !mission.waiting.length);
  return (
    <section className="mission-log" aria-labelledby="mission-log-heading">
      <div className="editor-section-heading">
        <h2 id="mission-log-heading">What it did</h2>
        <p className="muted">What reached {agentName} and what it did about it, oldest first.</p>
      </div>
      {mission?.hasEarlier && (
        <Link
          className="text-action"
          href={agentLinks.activity(agentId, { before: mission.entries[0]?.seq })}
        >
          Show what came before
        </Link>
      )}
      {empty ? (
        <p className="muted">Nothing yet. It fills up once {agentName} works.</p>
      ) : (
        <div className="mission-log-entries">
          <SessionLog
            // What waits or is being written now belongs after the newest entry only.
            session={before ? { ...mission, waiting: [], preview: '' } : mission}
            agentName={agentName}
            linked
          />
        </div>
      )}
      {before && (
        <Link className="text-action" href={agentLinks.activity(agentId)}>
          Back to the newest
        </Link>
      )}
    </section>
  );
}
