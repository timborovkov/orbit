'use client';

import { useEffect, useId, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { browserViewport, type TakeoverInput } from '@/lib/browser/takeover';

const purposeLabels: Record<string, string> = {
  task: 'Browsing',
  submit: 'Carrying out an approved action',
  login: 'Signing in',
  takeover: 'Administrator takeover',
};

type BrowserLiveStatus = { session: { purpose: string; site: string } | null };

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
        setFrame('');
        setStatus(JSON.parse(event.data) as BrowserLiveStatus);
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

function LiveFrame({
  frame,
  takeover,
  pending,
  call,
}: {
  frame: string;
  takeover: boolean;
  pending: boolean;
  call: Call;
}) {
  // eslint-disable-next-line @next/next/no-img-element -- live JPEG frames
  const picture = <img src={`data:image/jpeg;base64,${frame}`} alt="The agent’s browser" />;
  if (!takeover) return <div className="browser-live-frame">{picture}</div>;
  return (
    <button
      type="button"
      className="browser-live-frame"
      aria-label="Click this point in the page"
      disabled={pending}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        send(call, {
          type: 'click',
          x: Math.round(((event.clientX - box.left) / box.width) * browserViewport.width),
          y: Math.round(((event.clientY - box.top) / box.height) * browserViewport.height),
        });
      }}
    >
      {picture}
    </button>
  );
}

const send = (call: Call, input: TakeoverInput) => call('input', 'POST', input);

function TakeoverControls({ pending, call }: { pending: boolean; call: Call }) {
  const textId = useId();
  const [text, setText] = useState('');
  return (
    <div className="grid gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!text) return;
          send(call, { type: 'type', text });
          setText('');
        }}
      >
        <label htmlFor={textId} className="sr-only">
          Text to type into the page
        </label>
        <Input
          id={textId}
          value={text}
          maxLength={500}
          autoComplete="off"
          placeholder="Type into the focused field"
          onChange={(event) => setText(event.target.value)}
          className="min-w-0 flex-1"
        />
        <Button type="submit" variant="outline" disabled={pending || !text}>
          Type
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {(['Enter', 'Tab', 'Backspace', 'Escape'] as const).map((key) => (
          <Button
            key={key}
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => send(call, { type: 'key', key })}
          >
            {key}
          </Button>
        ))}
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => send(call, { type: 'scroll', dy: -600 })}
        >
          Scroll up
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => send(call, { type: 'scroll', dy: 600 })}
        >
          Scroll down
        </Button>
        <Button type="button" disabled={pending} onClick={() => call('takeover', 'DELETE')}>
          Hand back to the agent
        </Button>
      </div>
    </div>
  );
}

function StartTakeover({
  session,
  sites,
  pending,
  call,
}: {
  session: BrowserLiveStatus['session'];
  sites: LiveSite[];
  pending: boolean;
  call: Call;
}) {
  const working = sites.find(({ site }) => site === session?.site);
  if (session && working)
    return (
      <div className="grid justify-items-start gap-2">
        <Button
          type="button"
          disabled={pending || session.purpose === 'submit'}
          onClick={() => call('takeover', 'POST', { site: working.site })}
        >
          Take over now
        </Button>
        <p className="muted">
          {session.purpose === 'submit'
            ? 'You can take over once the approved action finishes.'
            : 'The agent stops browsing and you continue from the page it is on. Text it has not submitted is lost.'}
        </p>
      </div>
    );
  return (
    <div className="flex flex-wrap gap-2">
      {sites.map(({ site, label, challenge }) => (
        <Button
          key={site}
          type="button"
          variant={challenge ? 'default' : 'outline'}
          disabled={pending || Boolean(session)}
          onClick={() => call('takeover', 'POST', { site })}
        >
          Take over {label}
        </Button>
      ))}
    </div>
  );
}

export function BrowserLiveView({ agentId, sites }: { agentId: string; sites: LiveSite[] }) {
  const base = `/api/agents/${agentId}/browser`;
  const { status, setStatus, frame, unavailable } = useBrowserStream(base);
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();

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
  const takeover = session?.purpose === 'takeover';
  return (
    <div className="grid gap-3">
      <p role="status">
        {session
          ? `${purposeLabels[session.purpose] ?? 'Working'} on ${
              sites.find(({ site }) => site === session.site)?.label ?? session.site
            }`
          : 'No browser session is open.'}
      </p>
      {session && frame ? (
        <LiveFrame frame={frame} takeover={takeover} pending={pending} call={call} />
      ) : null}
      {takeover ? (
        <TakeoverControls pending={pending} call={call} />
      ) : (
        <StartTakeover session={session} sites={sites} pending={pending} call={call} />
      )}
      {error ? <FieldError className="form-error">{error}</FieldError> : null}
    </div>
  );
}
