import type { ReactNode } from 'react';

import { ChevronDown } from 'lucide-react';

import { Moment } from '@/app/moment';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { ExternalLink } from '@/components/external-link';
import type {
  SessionLogAction,
  SessionLogCall,
  SessionLogEntry,
  SessionLogEvent,
  SessionLogProposal,
  SessionLogSource,
  SessionView,
} from '@/lib/server/session-queries';

const plain = 'whitespace-pre-wrap wrap-anywhere';

const words = (name: string) => {
  const text = name.replaceAll(/[._:-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const entryId = (seq: number) => `log-${seq}`;

/** Opens the page of an agent's log that holds this entry, with what came right after it. */
export const logEntryQuery = (seq: number) => `?tab=log&logBefore=${seq + 8}#${entryId(seq)}`;

/** What happened in a session, oldest first. Every text in it is shown as plain text. */
export function SessionLog({
  session,
  agentName,
  administrator = 'Administrator',
  linked = false,
  renderProposal,
}: {
  session: Pick<SessionView, 'entries' | 'waiting' | 'preview'>;
  agentName: string;
  /** How to call whoever writes as the administrator. */
  administrator?: string;
  /** Lets a link point at one entry. Only one log on a page can. */
  linked?: boolean;
  renderProposal?: (proposal: SessionLogProposal) => ReactNode;
}) {
  return (
    <>
      {session.entries.map((entry) => {
        const content = (
          <LogEntry
            key={entry.seq}
            entry={entry}
            agentName={agentName}
            administrator={administrator}
            renderProposal={renderProposal}
          />
        );
        return linked ? (
          <div key={entry.seq} id={entryId(entry.seq)} className="mission-log-entry">
            {content}
          </div>
        ) : (
          content
        );
      })}
      {session.waiting.map((event) => (
        <LogEvent key={event.id} event={event} administrator={administrator} />
      ))}
      {session.preview && (
        <Message from="assistant">
          <MessageContent>
            <strong>{agentName}</strong>
            <p className={plain}>{session.preview}</p>
          </MessageContent>
        </Message>
      )}
    </>
  );
}

function LogEntry({
  entry,
  agentName,
  administrator,
  renderProposal,
}: {
  entry: SessionLogEntry;
  agentName: string;
  administrator: string;
  renderProposal?: (proposal: SessionLogProposal) => ReactNode;
}) {
  if (entry.kind === 'events')
    return entry.events.map((event) => (
      <LogEvent key={event.id} event={event} administrator={administrator} />
    ));
  return (
    <Message from="assistant">
      <MessageContent className="w-full">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <strong>
            {agentName}
            {entry.version !== null && ` · v${entry.version}`}
          </strong>
          <span className="muted text-xs">
            <Moment at={entry.at} />
          </span>
        </p>
        {entry.text && <p className={plain}>{entry.text}</p>}
        {entry.calls.length > 0 && (
          <ul className="grid min-w-0 gap-2" role="list" aria-label="What it did">
            {entry.calls.map((call) => (
              <li key={call.position} className="min-w-0">
                <LogCall call={call} />
                {call.sources.length > 0 && <LogSources sources={call.sources} />}
              </li>
            ))}
          </ul>
        )}
        {renderProposal &&
          entry.proposals.map((proposal) => (
            <div key={proposal.id}>{renderProposal(proposal)}</div>
          ))}
      </MessageContent>
    </Message>
  );
}

function LogEvent({ event, administrator }: { event: SessionLogEvent; administrator: string }) {
  if (event.source === 'orbit')
    return (
      <div className="muted grid gap-1 text-xs">
        <p>
          Orbit · {words(event.type)} · <Moment at={event.at} />
        </p>
        <p className={plain}>{event.body}</p>
      </div>
    );
  return (
    <Message from="user">
      <MessageContent>
        <p className="flex flex-wrap items-baseline gap-x-2">
          <strong>{event.source === 'administrator' ? administrator : 'From outside'}</strong>
          <span className="muted text-xs">
            {event.type !== 'message' && event.type !== 'test.event' && `${words(event.type)} · `}
            <Moment at={event.at} />
          </span>
        </p>
        <p className={plain}>{event.body}</p>
      </MessageContent>
    </Message>
  );
}

function callState({ status, failed, action }: SessionLogCall) {
  if (action) return actionState(action);
  if (status !== 'done') return 'Working on it';
  return failed ? 'Failed' : 'Done';
}

function actionState({ decision, review, delivery }: SessionLogAction) {
  if (delivery) return words(delivery);
  if (review === 'pending') return 'Waiting for approval';
  if (review) return words(review);
  if (decision === 'suppressed') return 'Not sent';
  return decision === 'deny' ? 'Refused' : 'Allowed';
}

function LogCall({ call }: { call: SessionLogCall }) {
  const { action } = call;
  return (
    // What would go out is the point of a proposal, so it shows without opening anything.
    <details className="run-detail rounded-md border border-border" open={Boolean(action)}>
      <summary>
        <div>
          <span className="run-title">{words(call.tool)}</span>
        </div>
        <span className="state-label">{callState(call)}</span>
        <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
      </summary>
      <div className="grid min-w-0 gap-3 p-3">
        {action && <LogAction action={action} />}
        <LogText label="Asked for" text={call.input} />
        {call.result !== null && <LogText label="Result" text={call.result} />}
      </div>
    </details>
  );
}

function LogSources({ sources }: { sources: SessionLogSource[] }) {
  return (
    <ul className="muted mt-1 grid min-w-0 gap-1 text-xs" role="list" aria-label="Sources">
      {sources.map(({ title, url }) => (
        <li key={url ?? title} className="wrap-anywhere">
          {url ? <ExternalLink href={url}>{title}</ExternalLink> : title}
        </li>
      ))}
    </ul>
  );
}

function LogText({ label, text }: { label: string; text: string }) {
  return (
    <div className="grid min-w-0 gap-1">
      <p className="muted text-xs font-medium">{label}</p>
      <pre
        // A long text scrolls, so the keyboard has to reach it.
        tabIndex={0}
        aria-label={label}
        className={`${plain} max-h-80 overflow-y-auto rounded-md bg-secondary p-2 text-xs`}
      >
        {text}
      </pre>
    </div>
  );
}

/** The exact content of a proposed or delivered action, with Orbit's decision on it. */
function LogAction({ action }: { action: SessionLogAction }) {
  const notes = action.deliveryReason ? [...action.reasons, action.deliveryReason] : action.reasons;
  return (
    <section className="grid min-w-0 gap-3" aria-label="Proposed action">
      <dl className="grid min-w-0 gap-2 text-sm">
        {action.recipients.length > 0 && <Detail label="To" value={action.recipients.join(', ')} />}
        {Object.entries(action.payload).map(([key, value]) => (
          <Detail
            key={key}
            label={words(key.replaceAll(/([a-z])([A-Z])/g, '$1 $2').toLowerCase())}
            value={typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
          />
        ))}
      </dl>
      {notes.map((note) => (
        <p key={note} className="muted text-xs">
          {note}
        </p>
      ))}
    </section>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="muted text-xs">{label}</dt>
      <dd className={plain}>{value}</dd>
    </div>
  );
}

/** What the agent keeps in mind: its plan, its notes and the tasks it handed out. */
export function SessionWork({
  session,
}: {
  session: Pick<SessionView, 'plan' | 'notes' | 'tasks'>;
}) {
  return (
    <div className="grid min-w-0 gap-4">
      <WorkText label="Plan" text={session.plan} />
      <WorkText label="Notes" text={session.notes} />
      {session.tasks.length > 0 && (
        <section className="grid min-w-0 gap-2" aria-label="Delegated tasks">
          <h3>Delegated tasks</h3>
          <ul className="grid min-w-0 gap-2" role="list">
            {session.tasks.map((task) => (
              <li key={task.id} className="min-w-0">
                <details className="run-detail rounded-md border border-border">
                  <summary>
                    <div>
                      <span className="run-title">{task.objective}</span>
                    </div>
                    <span className="state-label">{sessionStatusLabel(task.status)}</span>
                    <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
                  </summary>
                  <div className="grid min-w-0 gap-3 p-3">
                    <LogText label="Task" text={task.objective} />
                    {task.report && <LogText label="Report" text={task.report} />}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function WorkText({ label, text }: { label: string; text: string }) {
  return (
    <section className="grid min-w-0 gap-1" aria-label={label}>
      <h3>{label}</h3>
      {text ? <p className={plain}>{text}</p> : <p className="muted">Nothing written yet.</p>}
    </section>
  );
}

const statusLabels: Record<SessionView['status'], string> = {
  awake: 'Working on it',
  sleeping: 'Waiting',
  ended: 'Ended',
  failed: 'Failed',
};
export const sessionStatusLabel = (status: SessionView['status']) => statusLabels[status];

/** AI spending in dollars. One try can cost a fraction of a cent. */
export function sessionCost(spendMicros: number) {
  const dollars = spendMicros / 1_000_000;
  return `$${dollars.toFixed(dollars > 0 && dollars < 0.01 ? 4 : 2)}`;
}
