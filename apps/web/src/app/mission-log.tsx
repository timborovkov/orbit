import Link from 'next/link';

import { ChevronDown } from 'lucide-react';

import { Moment } from '@/app/moment';
import type { LogCall, LogEntry, LogEvent, MissionLogPage } from '@/lib/server/mission-log';

const words = (name: string) => {
  const text = name.replaceAll(/[._:-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const senders = { administrator: 'You', external: 'From outside', orbit: 'Orbit' } as const;

function Event({ event }: { event: LogEvent }) {
  return (
    <li className="decision">
      <p className="decision-heading">
        <strong>{senders[event.source]}</strong>
        {event.type !== 'message' && <span className="muted">{words(event.type)}</span>}
        <Moment at={event.at} />
      </p>
      <blockquote className="mission-log-text">{event.body}</blockquote>
    </li>
  );
}

function callState({ status, failed }: LogCall) {
  if (status !== 'done') return 'Working on it';
  return failed ? 'Did not work' : 'Done';
}

function Call({ call }: { call: LogCall }) {
  return (
    <details className="run-detail">
      <summary>
        <div>
          <span className="run-title">{words(call.tool)}</span>
        </div>
        <span className="state-label" data-tone={call.failed ? 'attention' : 'quiet'}>
          {callState(call)}
        </span>
        <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
      </summary>
      {[
        { label: 'Asked for', text: call.input },
        { label: 'Result', text: call.result },
      ].map(
        ({ label, text }) =>
          text !== null && (
            <div key={label} className="mission-log-part">
              <p className="muted">{label}</p>
              {/* A long text scrolls, so the keyboard has to reach it. */}
              <pre tabIndex={0} aria-label={`${label}, ${words(call.tool)}`}>
                {text}
              </pre>
            </div>
          ),
      )}
    </details>
  );
}

function Entry({ entry, agentName }: { entry: LogEntry; agentName: string }) {
  if (entry.kind === 'events')
    return entry.events.map((event) => <Event key={event.id} event={event} />);
  return (
    <li className="decision">
      <p className="decision-heading">
        <strong>{agentName}</strong>
        <Moment at={entry.at} />
      </p>
      {entry.text && <p className="mission-log-text">{entry.text}</p>}
      {entry.calls.map((call) => (
        <Call key={call.position} call={call} />
      ))}
    </li>
  );
}

/** What reached the agent and what it did about it, oldest first. */
export function MissionLog({
  agentId,
  agentName,
  log,
}: {
  agentId: string;
  agentName: string;
  log: MissionLogPage | null;
}) {
  const page = `/agents/${agentId}?tab=log`;
  const empty = !log || (!log.entries.length && !log.waiting.length);
  return (
    <section className="mission-log" aria-labelledby="mission-log-heading">
      <div className="editor-section-heading">
        <h2 id="mission-log-heading">What it did</h2>
        <p className="muted">What reached {agentName} and what it did about it, oldest first.</p>
      </div>
      {log?.earlier && (
        <Link className="text-action" href={`${page}&logBefore=${log.earlier}`}>
          Show what came before
        </Link>
      )}
      {empty ? (
        <p className="muted">Nothing yet. It fills up once {agentName} works.</p>
      ) : (
        <ol className="decisions">
          {log.entries.map((entry) => (
            <Entry key={entry.seq} entry={entry} agentName={agentName} />
          ))}
        </ol>
      )}
      {log && log.waiting.length > 0 && (
        <>
          <h3>Not read yet</h3>
          <ol className="decisions">
            {log.waiting.map((event) => (
              <Event key={event.id} event={event} />
            ))}
          </ol>
        </>
      )}
      {log?.before && (
        <Link className="text-action" href={page}>
          Back to the newest
        </Link>
      )}
    </section>
  );
}
