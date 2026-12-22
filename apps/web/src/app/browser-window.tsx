import { type ReactNode, type RefObject, useCallback, useRef, useState } from 'react';

import { ArrowLeft, ArrowRight, Maximize2, RotateCw, X } from 'lucide-react';

import { BrowserPage } from '@/app/browser-page';
import { Button } from '@/components/ui/button';
import type { BrowserLiveStatus, BrowserTabState, TakeoverEvent } from '@/lib/browser/takeover';

type Session = NonNullable<BrowserLiveStatus['session']>;
type Send = (event: TakeoverEvent) => void;

function BarButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function Tabs({ tabs, send }: { tabs: BrowserTabState[]; send: Send }) {
  return (
    <ul className="browser-window-tabs" aria-label="Browser tabs">
      {tabs.map(({ id, title, url, active }) => {
        const name = title || url || 'New tab';
        return (
          <li key={id} data-active={active || undefined}>
            <button
              type="button"
              aria-current={active ? 'true' : undefined}
              onClick={() => send({ type: 'select-tab', tab: id })}
            >
              {name}
            </button>
            <button
              type="button"
              aria-label={`Close ${name}`}
              onClick={() => send({ type: 'close-tab', tab: id })}
            >
              <X aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function AddressBar({
  url,
  field,
  onOpen,
}: {
  url: string;
  field: RefObject<HTMLInputElement | null>;
  onOpen?: (address: string) => void;
}) {
  // What is being typed; otherwise the bar follows the page.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = url === 'about:blank' ? '' : url;
  return (
    <form
      className="browser-window-address"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft?.trim()) onOpen?.(draft);
        field.current?.blur();
      }}
    >
      <input
        ref={field}
        aria-label="Address"
        value={draft ?? shown}
        readOnly={!onOpen}
        maxLength={2048}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        placeholder={onOpen ? 'Search or enter an address' : undefined}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.currentTarget.blur();
        }}
      />
    </form>
  );
}

/** The agent's browser as a window. During a takeover it works like one; otherwise it is watched. */
export function BrowserWindow({
  session,
  frame,
  cursor,
  send,
}: {
  session: Session;
  frame: string;
  cursor: string;
  send: Send;
}) {
  const shell = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const focusAddress = useCallback(() => address.current?.focus(), []);
  const takeover = session.purpose === 'takeover';
  const url = session.tabs.find(({ active }) => active)?.url ?? '';
  return (
    <div ref={shell} className="browser-window" tabIndex={-1}>
      {session.tabs.length > 1 && <Tabs tabs={session.tabs} send={send} />}
      <div className="browser-window-bar">
        {takeover && (
          <>
            <BarButton label="Back" disabled={!session.back} onClick={() => send({ type: 'back' })}>
              <ArrowLeft aria-hidden="true" />
            </BarButton>
            <BarButton
              label="Forward"
              disabled={!session.forward}
              onClick={() => send({ type: 'forward' })}
            >
              <ArrowRight aria-hidden="true" />
            </BarButton>
            <BarButton label="Reload" onClick={() => send({ type: 'reload' })}>
              <RotateCw aria-hidden="true" />
            </BarButton>
          </>
        )}
        <AddressBar
          url={url}
          field={address}
          onOpen={takeover ? (value) => send({ type: 'open', address: value }) : undefined}
        />
        <BarButton
          label="Full screen"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            else void shell.current?.requestFullscreen?.();
          }}
        >
          <Maximize2 aria-hidden="true" />
        </BarButton>
      </div>
      <div className="browser-window-page">
        {frame && (
          // eslint-disable-next-line @next/next/no-img-element -- live JPEG frames
          <img src={`data:image/jpeg;base64,${frame}`} alt="The agent’s browser" />
        )}
        {takeover && (
          <BrowserPage
            cursor={cursor}
            send={send}
            onAddress={focusAddress}
            onLeave={() => shell.current?.focus()}
          />
        )}
      </div>
    </div>
  );
}
