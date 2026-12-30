'use client';

import type { ReactNode } from 'react';

import { clockTime, dayName, fullTime, RenderedAt, useNow, useTimeZone } from '@/app/viewer-clock';

/** Gives the first paint the server's time, so it matches before the clock starts. */
export function Clock({ now, children }: { now: string; children: ReactNode }) {
  return <RenderedAt value={Date.parse(now)}>{children}</RenderedAt>;
}

function distance(at: number, now: number) {
  const ahead = at > now;
  const minutes = Math.round(Math.abs(at - now) / 60_000);
  if (minutes < 1) return ahead ? 'in a moment' : 'just now';
  const text =
    minutes < 60
      ? `${minutes} min`
      : minutes < 48 * 60
        ? `${Math.round(minutes / 60)} h`
        : `${Math.round(minutes / 1440)} days`;
  return ahead ? `in ${text}` : `${text} ago`;
}

/** A time as the reader would say it, in the reader's own timezone. */
export function Moment({
  at,
  as = 'day',
}: {
  at: string;
  as?: 'day' | 'sentence' | 'distance' | 'due';
}) {
  const now = useNow();
  const timeZone = useTimeZone();
  const time = Date.parse(at);
  // Work that is due starts within seconds, however long ago its time came.
  const text =
    as === 'day' || as === 'sentence'
      ? `${dayName(time, now, timeZone, as === 'sentence')} ${clockTime(time, timeZone)}`
      : as === 'due' && time <= now
        ? 'any moment now'
        : distance(time, now);
  return (
    <time dateTime={at} title={fullTime(time, timeZone)}>
      {text}
    </time>
  );
}
