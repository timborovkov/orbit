import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from 'react';

import { browserViewport, type TakeoverEvent } from '@/lib/browser/takeover';

type Send = (event: TakeoverEvent) => void;

const namedKeys =
  /^(?:Enter|Tab|Escape|Backspace|Delete|Home|End|PageUp|PageDown|Arrow(?:Up|Down|Left|Right))$/;

/** The page position under a pointer, whatever size the picture is shown at. */
function pagePoint(element: Element, event: { clientX: number; clientY: number }) {
  const box = element.getBoundingClientRect();
  const scale = (value: number, size: number, limit: number) =>
    Math.round(Math.max(0, Math.min(1, value / size)) * limit);
  return {
    x: scale(event.clientX - box.left, box.width, browserViewport.width),
    y: scale(event.clientY - box.top, box.height, browserViewport.height),
  };
}

/** The key press to send, or null for text, which arrives as input. A Mac's ⌘ acts as Ctrl. */
function keyPress(event: KeyboardEvent) {
  const control = (event.ctrlKey || event.metaKey) && !event.getModifierState('AltGraph');
  const letter = control && /^[a-z0-9]$/i.test(event.key);
  if (!letter && !namedKeys.test(event.key)) return null;
  const key = letter ? event.key.toLowerCase() : event.key;
  return `${control ? 'Control+' : ''}${event.altKey ? 'Alt+' : ''}${event.shiftKey ? 'Shift+' : ''}${key}`;
}

/** Undo the space the field holds so that a phone's Backspace has something to delete. */
function typedText(value: string) {
  return value.startsWith(' ') ? value.slice(1) : value.slice(0, -1);
}

/**
 * The page itself: a transparent text field over the live picture takes the pointer, keyboard,
 * paste, input methods and phone keyboards, and passes them to the agent's browser.
 */
export function BrowserPage({
  cursor,
  send,
  onAddress,
  onLeave,
}: {
  cursor: string;
  send: Send;
  onAddress: () => void;
  onLeave: () => void;
}) {
  const surface = useRef<HTMLTextAreaElement>(null);
  const touch = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const press = useRef({ at: 0, x: 0, y: 0, clicks: 1 });

  useEffect(() => {
    const element = surface.current;
    if (!element) return;
    // React listens for wheel passively, which could not keep Orbit itself from scrolling.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 40 : 1;
      const limit = (value: number) => Math.max(-5000, Math.min(5000, value * unit));
      send({
        type: 'wheel',
        ...pagePoint(element, event),
        dx: limit(event.deltaX),
        dy: limit(event.deltaY),
      });
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [send]);

  function button(type: 'down' | 'up', event: PointerEvent, clicks: number) {
    const which = event.button === 1 ? 'middle' : 'left';
    send({ type, ...pagePoint(event.currentTarget, event), button: which, clicks });
  }

  function down(event: PointerEvent) {
    if (event.button > 1) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    if (event.pointerType === 'touch') {
      touch.current = { x: event.clientX, y: event.clientY, moved: false };
      return;
    }
    const last = press.current;
    const near = Math.hypot(event.clientX - last.x, event.clientY - last.y) < 5;
    const again = near && event.timeStamp - last.at < 500;
    const clicks = again ? (last.clicks % 3) + 1 : 1;
    press.current = { at: event.timeStamp, x: event.clientX, y: event.clientY, clicks };
    button('down', event, clicks);
  }

  function move(event: PointerEvent) {
    const point = pagePoint(event.currentTarget, event);
    if (event.pointerType !== 'touch') return send({ type: 'move', ...point });
    // A finger scrolls the page it is on.
    const from = touch.current;
    if (!from) return;
    const [dx, dy] = [from.x - event.clientX, from.y - event.clientY];
    if (!from.moved && Math.hypot(dx, dy) < 8) return;
    const zoom = browserViewport.width / event.currentTarget.getBoundingClientRect().width;
    touch.current = { x: event.clientX, y: event.clientY, moved: true };
    send({ type: 'wheel', ...point, dx: dx * zoom, dy: dy * zoom });
  }

  function up(event: PointerEvent) {
    if (event.button > 1) return;
    if (event.pointerType === 'touch') {
      const tapped = touch.current && !touch.current.moved;
      touch.current = null;
      if (!tapped) return;
      button('down', event, 1);
    }
    button('up', event, event.pointerType === 'touch' ? 1 : press.current.clicks);
  }

  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    const key = keyPress(event);
    // Paste reaches the field as input.
    if (!key || key === 'Control+v' || key === 'Control+Shift+v') return;
    event.preventDefault();
    if (key === 'Shift+Escape') onLeave();
    else if (key === 'Control+l') onAddress();
    else if (key === 'Control+r') send({ type: 'reload' });
    else if (key === 'Control+c') send({ type: 'copy' });
    else {
      if (key === 'Control+x') send({ type: 'copy' });
      send({ type: 'key', key });
    }
  }

  function input(field: HTMLTextAreaElement) {
    const text = typedText(field.value);
    if (!field.value) send({ type: 'key', key: 'Backspace' });
    else if (text) send({ type: 'text', text: text.slice(0, 10_000) });
    field.value = ' ';
    field.setSelectionRange(1, 1);
  }

  return (
    <textarea
      ref={surface}
      className="browser-window-input"
      aria-label="The agent’s browser page. Press Shift and Escape to leave it."
      autoCapitalize="off"
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      defaultValue=" "
      style={{ cursor }}
      onFocus={(event) => event.currentTarget.setSelectionRange(1, 1)}
      onMouseDown={(event) => {
        // Keep the field's own caret and selection out of it.
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
      }}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => (touch.current = null)}
      onKeyDown={keyDown}
      onInput={(event) => {
        if (!event.nativeEvent.isComposing) input(event.currentTarget);
      }}
      onCompositionEnd={(event) => input(event.currentTarget)}
    />
  );
}
