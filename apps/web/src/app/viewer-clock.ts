'use client';

import { createContext, use, useSyncExternalStore } from 'react';

const step = 20_000;
/** When the page was rendered, so the first paint in the browser matches it. */
export const RenderedAt = createContext(0);

function subscribe(changed: () => void) {
  const timer = setInterval(changed, step);
  return () => clearInterval(timer);
}
const never = () => () => undefined;
const viewerZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function useNow() {
  const renderedAt = use(RenderedAt);
  return useSyncExternalStore(
    subscribe,
    // Never behind the server, whose records can be newer than the last step.
    () => Math.max(renderedAt, Math.floor(Date.now() / step) * step),
    () => renderedAt,
  );
}

export function useTimeZone() {
  return useSyncExternalStore(never, viewerZone, () => 'UTC');
}

/** A calendar day in one timezone, for telling today from tomorrow. */
export function dayKey(at: number, timeZone: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(at);
}

export function clockTime(at: number, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

/** Today, a weekday or a date, whichever says it shortest. */
export function dayName(at: number, now: number, timeZone: string, within: boolean) {
  const day = dayKey(at, timeZone);
  const near = [
    ['Yesterday', -1],
    ['Today', 0],
    ['Tomorrow', 1],
  ] as const;
  const named = near.find(([, offset]) => dayKey(now + offset * 86_400_000, timeZone) === day);
  if (named) return within ? named[0].toLowerCase() : named[0];
  const close = Math.abs(at - now) < 6 * 86_400_000;
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    ...(close ? { weekday: 'long' } : { day: 'numeric', month: 'short' }),
  }).format(at);
}

export function shortDay(at: number, timeZone: string) {
  return new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', day: 'numeric' }).format(
    at,
  );
}

export function fullTime(at: number, timeZone: string) {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(at);
  return `${time} (${timeZone})`;
}
