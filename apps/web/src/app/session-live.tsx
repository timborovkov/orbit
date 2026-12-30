import { Moment } from '@/app/moment';
import { Loader } from '@/components/ai-elements/loader';
import type { SessionView } from '@/lib/server/session-queries';
import { sessionStatusLabel } from '@/lib/session-display';

/** What the agent is doing now, below its log. */
export function SessionProgress({ session, lost }: { session: SessionView; lost: boolean }) {
  const working = session.status === 'awake' || session.waiting.length > 0;
  return (
    <>
      {working && !session.preview && (
        <div className="playground-status" role="status">
          <Loader />
          <span>{session.waiting.length ? 'Starting…' : 'Working on it…'}</span>
        </div>
      )}
      {!working && session.wakeAt && (
        <p className="muted" role="status">
          {sessionStatusLabel(session.status)} until <Moment at={session.wakeAt} as="sentence" />
          {session.wakeReason && `. ${session.wakeReason}`}
        </p>
      )}
      {session.lastError && (
        <p role="alert" className="form-error">
          {session.lastError}
        </p>
      )}
      {lost && (
        <p role="alert" className="form-error">
          Lost the connection. Trying again…
        </p>
      )}
    </>
  );
}
