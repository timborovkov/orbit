'use client';

import { useCallback, useEffect, useState } from 'react';

import { Moment } from '@/app/moment';
import { sessionStatusLabel } from '@/app/session-log';
import { Loader } from '@/components/ai-elements/loader';
import type { SessionView } from '@/lib/server/session-queries';

/** How soon to look again: at once while the agent writes, rarely while it waits for a time. */
function pollAfter(session: SessionView) {
  if (session.status === 'awake' || session.waiting.length) return 500;
  if (session.wakeAt || session.tasks.some(({ status }) => status === 'awake')) return 3000;
  return null;
}

/** Add what is new to what the page already holds. */
function merge(old: SessionView | null, next: SessionView, from: number): SessionView {
  // The answer does not reach back to `from`, so there would be a gap.
  if (old?.id !== next.id || next.hasEarlier) return next;
  return {
    ...next,
    hasEarlier: old.hasEarlier,
    entries: [...old.entries.filter(({ seq }) => seq < from), ...next.entries],
  };
}

/** A session that stays current while the agent works on it. `active`: the agent may work now. */
export function useLiveSession(agentId: string, initial: SessionView | null, active: boolean) {
  const [session, setSession] = useState(initial);
  const [rendered, setRendered] = useState(initial);
  const [lost, setLost] = useState(false);
  // The server rendered the page again, for example after a review.
  if (rendered !== initial) {
    setRendered(initial);
    setSession(initial);
  }

  const read = useCallback(
    async (sessionId: string, from: number, signal?: AbortSignal) => {
      const response = await fetch(`/api/agents/${agentId}/sessions/${sessionId}?from=${from}`, {
        signal,
      });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()) as SessionView;
    },
    [agentId],
  );
  const open = useCallback(
    async (sessionId: string) => {
      setSession(await read(sessionId, 1));
      setLost(false);
    },
    [read],
  );

  useEffect(() => {
    const delay = session && pollAfter(session);
    if (!session || !delay) return;
    const stop = new AbortController();
    // The newest entry can still change: its tool calls finish after it was written.
    const from = session.entries.at(-1)?.seq ?? 1;
    const timer = setTimeout(
      () => {
        read(session.id, from, stop.signal).then(
          (next) => {
            if (stop.signal.aborted) return;
            setLost(false);
            setSession((old) => merge(old, next, from));
          },
          () => {
            if (stop.signal.aborted) return;
            setLost(true);
            setSession((old) => old && { ...old });
          },
        );
      },
      active && !lost ? delay : 5000,
    );
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [session, active, lost, read]);

  return { session, open, close: useCallback(() => setSession(null), []), lost };
}

export async function postMessage(url: string, body: Record<string, unknown>) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (!response) return { error: 'Could not reach Orbit. Send it again.' };
  if (!response.ok)
    return {
      error:
        response.status === 409
          ? await response.text()
          : 'Orbit could not take this message. Reload the page and send it again.',
    };
  return (await response.json()) as { sessionId: string };
}

/** What the agent is doing now, below its log. */
export function SessionProgress({ session, lost }: { session: SessionView; lost: boolean }) {
  const working = session.status === 'awake' || session.waiting.length > 0;
  return (
    <>
      {working && !session.preview && (
        <div className="playground-status" role="status">
          <Loader />
          <span>{session.status === 'awake' ? 'Working on it…' : 'Starting…'}</span>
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
