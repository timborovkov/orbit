'use client';

import { useEffect, useId, useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { browserViewport, type TakeoverInput } from '@/lib/browser/takeover';

type LiveStatus = {
  session: { purpose: string; site: string } | null;
  frameAt: number | null;
};

const purposeLabels: Record<string, string> = {
  task: 'Browsing',
  submit: 'Carrying out an approved action',
  login: 'Signing in',
  takeover: 'Administrator takeover',
};

export function BrowserLiveView({
  agentId,
  sites,
}: {
  agentId: string;
  sites: { site: string; label: string; challenge: boolean }[];
}) {
  const textId = useId();
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [pending, startTransition] = useTransition();
  const base = `/api/agents/${agentId}/browser`;
  const takeover = status?.session?.purpose === 'takeover';

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`${base}/status`, { cache: 'no-store' });
        if (cancelled) return;
        if (response.ok) {
          const next = (await response.json()) as LiveStatus;
          setStatus(next);
          timer = setTimeout(() => void poll(), next.session ? 1500 : 5000);
          return;
        }
        setStatus(null);
      } catch {
        if (cancelled) return;
      }
      timer = setTimeout(() => void poll(), 10_000);
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [base]);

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
          setStatus((await response.json()) as LiveStatus);
        else if (method === 'DELETE') setStatus({ session: null, frameAt: null });
      } catch {
        setError('The browser is unreachable. Try again.');
      }
    });
  }

  const input = (value: TakeoverInput) => call('input', 'POST', value);

  if (status === null)
    return (
      <p className="muted" role="status">
        Live view is unavailable. The web service needs the worker’s private address.
      </p>
    );

  return (
    <div className="grid gap-3">
      <p role="status">
        {status.session
          ? `${purposeLabels[status.session.purpose] ?? 'Working'} on ${
              sites.find(({ site }) => site === status.session?.site)?.label ?? status.session.site
            }`
          : 'No browser session is open.'}
      </p>
      {status.session && status.frameAt ? (
        takeover ? (
          <button
            type="button"
            className="browser-live-frame"
            aria-label="Click this point in the page"
            disabled={pending}
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              input({
                type: 'click',
                x: Math.round(((event.clientX - box.left) / box.width) * browserViewport.width),
                y: Math.round(((event.clientY - box.top) / box.height) * browserViewport.height),
              });
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- live JPEG frames */}
            <img src={`${base}/frame?at=${status.frameAt}`} alt="The agent’s browser" />
          </button>
        ) : (
          <div className="browser-live-frame">
            {/* eslint-disable-next-line @next/next/no-img-element -- live JPEG frames */}
            <img src={`${base}/frame?at=${status.frameAt}`} alt="The agent’s browser" />
          </div>
        )
      ) : null}
      {takeover ? (
        <div className="grid gap-3">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (!text) return;
              input({ type: 'type', text });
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
                onClick={() => input({ type: 'key', key })}
              >
                {key}
              </Button>
            ))}
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => input({ type: 'scroll', dy: -600 })}
            >
              Scroll up
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => input({ type: 'scroll', dy: 600 })}
            >
              Scroll down
            </Button>
            <Button type="button" disabled={pending} onClick={() => call('takeover', 'DELETE')}>
              Hand back to the agent
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {sites.map(({ site, label, challenge }) => (
            <Button
              key={site}
              type="button"
              variant={challenge ? 'default' : 'outline'}
              disabled={pending || Boolean(status.session)}
              onClick={() => call('takeover', 'POST', { site })}
            >
              Take over {label}
            </Button>
          ))}
        </div>
      )}
      {error ? <FieldError className="form-error">{error}</FieldError> : null}
    </div>
  );
}
