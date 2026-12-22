'use client';

import { useEffect, useState, useTransition } from 'react';

import { BrowserWindow } from '@/app/browser-window';
import { useTakeoverInput } from '@/app/use-takeover-input';
import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import type { BrowserLiveStatus } from '@/lib/browser/takeover';

const purposeLabels: Record<string, string> = {
  task: 'Browsing',
  submit: 'Carrying out an approved action',
  login: 'Signing in',
  takeover: 'You are using the browser',
};

type LiveSite = { site: string; label: string; challenge: boolean };
type Call = (path: string, method: string, body?: unknown) => void;

/** Follow the agent's browser: which session is open, and its latest picture. */
function useBrowserStream(base: string) {
  const [status, setStatus] = useState<BrowserLiveStatus | null>(null);
  const [frame, setFrame] = useState('');
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let source: EventSource | undefined;
    let retry: number | undefined;
    function connect() {
      source = new EventSource(`${base}/stream`);
      source.addEventListener('status', (event: MessageEvent<string>) => {
        setUnavailable(false);
        const next = JSON.parse(event.data) as BrowserLiveStatus;
        if (!next.session) setFrame('');
        setStatus(next);
      });
      source.addEventListener('frame', (event: MessageEvent<string>) => setFrame(event.data));
      // The browser reconnects a dropped stream itself, but gives up on an error response.
      source.addEventListener('error', () => {
        if (source?.readyState !== EventSource.CLOSED) return;
        setUnavailable(true);
        retry = window.setTimeout(connect, 5000);
      });
    }
    connect();
    return () => {
      window.clearTimeout(retry);
      source?.close();
    };
  }, [base]);

  return { status, setStatus, frame, unavailable };
}

/** The one action on an open session, and what it does. */
function SessionBar({
  session,
  sites,
  pending,
  call,
}: {
  session: NonNullable<BrowserLiveStatus['session']>;
  sites: LiveSite[];
  pending: boolean;
  call: Call;
}) {
  const { purpose, site } = session;
  const known = sites.find((entry) => entry.site === site);
  const takeover = purpose === 'takeover';
  return (
    <div className="browser-session">
      <div className="min-w-0">
        <p role="status">
          {purposeLabels[purpose] ?? 'Working'} on {known?.label ?? site}
        </p>
        {!takeover && known && (
          <p className="muted">
            {purpose === 'submit'
              ? 'You can take over once the approved action finishes.'
              : 'Taking over stops the agent and reopens this page for you. Unsent text is lost.'}
          </p>
        )}
      </div>
      {takeover ? (
        <Button type="button" disabled={pending} onClick={() => call('takeover', 'DELETE')}>
          Hand back to the agent
        </Button>
      ) : known ? (
        <Button
          type="button"
          disabled={pending || purpose === 'submit'}
          onClick={() => call('takeover', 'POST', { site })}
        >
          Take over
        </Button>
      ) : null}
    </div>
  );
}

function OpenBrowser({
  sites,
  pending,
  call,
}: {
  sites: LiveSite[];
  pending: boolean;
  call: Call;
}) {
  return (
    <div className="grid gap-3">
      <p role="status">The agent is not browsing. Open its browser yourself on:</p>
      <div className="flex flex-wrap gap-2">
        {sites.map(({ site, label, challenge }) => (
          <Button
            key={site}
            type="button"
            variant={challenge ? 'default' : 'outline'}
            disabled={pending}
            onClick={() => call('takeover', 'POST', { site })}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function BrowserLiveView({ agentId, sites }: { agentId: string; sites: LiveSite[] }) {
  const base = `/api/agents/${agentId}/browser`;
  const { status, setStatus, frame, unavailable } = useBrowserStream(base);
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  const { send, cursor } = useTakeoverInput(base, setError);

  function call(path: string, method: string, body?: unknown) {
    startTransition(async () => {
      setError('');
      try {
        const response = await fetch(`${base}/${path}`, {
          method,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (!response.ok) {
          const detail = (await response.json().catch(() => null)) as { error?: string } | null;
          setError(detail?.error ?? 'The browser did not accept that request.');
          return;
        }
        if (response.headers.get('content-type')?.includes('json'))
          setStatus((await response.json()) as BrowserLiveStatus);
      } catch {
        setError('The browser is unreachable. Try again.');
      }
    });
  }

  if (unavailable || status === null)
    return (
      <p className="muted" role="status">
        {unavailable
          ? 'Live view is unavailable. The web service cannot reach the worker.'
          : 'Connecting to the browser…'}
      </p>
    );

  const { session } = status;
  return (
    <div className="grid gap-3">
      {session ? (
        <>
          <SessionBar session={session} sites={sites} pending={pending} call={call} />
          <BrowserWindow session={session} frame={frame} cursor={cursor} send={send} />
        </>
      ) : (
        <OpenBrowser sites={sites} pending={pending} call={call} />
      )}
      {error ? <FieldError className="form-error">{error}</FieldError> : null}
    </div>
  );
}
