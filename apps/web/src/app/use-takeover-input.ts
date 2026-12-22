import { useCallback, useRef, useState } from 'react';

import type { TakeoverEvent, TakeoverReply } from '@/lib/browser/takeover';

const maxBatch = 100;

/** Add an event, folding pointer and wheel movement that has not been sent yet into one. */
function enqueue(queue: TakeoverEvent[], event: TakeoverEvent) {
  const last = queue.at(-1);
  if (event.type === 'move' && last?.type === 'move') queue[queue.length - 1] = event;
  else if (event.type === 'wheel' && last?.type === 'wheel') {
    const add = (a: number, b: number) => Math.max(-5000, Math.min(5000, a + b));
    queue[queue.length - 1] = { ...event, dx: add(last.dx, event.dx), dy: add(last.dy, event.dy) };
  } else queue.push(event);
}

async function post(base: string, events: TakeoverEvent[]) {
  const response = await fetch(`${base}/input`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ events }),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new Error(detail?.error ?? 'The browser did not accept that.');
  }
  return (await response.json()) as TakeoverReply;
}

/** Send an administrator's input to the page in order, one request at a time. */
export function useTakeoverInput(base: string, onError: (message: string) => void) {
  const queue = useRef<TakeoverEvent[]>([]);
  const sending = useRef(false);
  const [cursor, setCursor] = useState('default');

  const send = useCallback(
    (event: TakeoverEvent) => {
      enqueue(queue.current, event);
      if (sending.current) return;
      sending.current = true;
      void (async () => {
        try {
          while (queue.current.length) {
            const reply = await post(base, queue.current.splice(0, maxBatch));
            onError('');
            if (reply.cursor) setCursor(reply.cursor === 'auto' ? 'default' : reply.cursor);
            // A browser may refuse the clipboard; the input still queued must reach the page.
            if (reply.copied)
              await navigator.clipboard
                .writeText(reply.copied)
                .catch(() => onError('Your browser did not allow copying from the page.'));
          }
        } catch (error) {
          queue.current = [];
          onError(
            error instanceof Error ? error.message : 'The browser is unreachable. Try again.',
          );
        } finally {
          sending.current = false;
        }
      })();
    },
    [base, onError],
  );
  return { send, cursor };
}
