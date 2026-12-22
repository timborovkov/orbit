'use client';

import Link from 'next/link';

import { clockTime, dayKey, shortDay, useNow, useTimeZone } from '@/app/viewer-clock';

export interface PostSlot {
  id: string;
  at: string;
  state: 'sent' | 'planned' | 'likely';
  href?: string;
}

const day = 86_400_000;
const words = { sent: 'Posted', planned: 'Planned', likely: 'Around then' } as const;

/** Two days back and four ahead, so the rhythm is visible at a glance. */
export function PostWeek({ slots }: { slots: PostSlot[] }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const byDay = Map.groupBy(slots, (slot) => dayKey(Date.parse(slot.at), timeZone));
  return (
    <ol className="post-week" aria-label="Posts this week">
      {[-2, -1, 0, 1, 2, 3, 4].map((offset) => {
        const at = now + offset * day;
        const items = byDay.get(dayKey(at, timeZone)) ?? [];
        return (
          <li key={offset} data-today={offset === 0} data-empty={items.length === 0}>
            <h4>{offset === 0 ? 'Today' : shortDay(at, timeZone)}</h4>
            {items.length === 0 && <p className="muted">No posts</p>}
            {items.slice(0, 4).map((slot) => {
              const content = (
                <>
                  <time dateTime={slot.at}>{clockTime(Date.parse(slot.at), timeZone)}</time>
                  <span>{words[slot.state]}</span>
                </>
              );
              return slot.href ? (
                <Link key={slot.id} href={slot.href} className="post-slot" data-state={slot.state}>
                  {content}
                </Link>
              ) : (
                <div key={slot.id} className="post-slot" data-state={slot.state}>
                  {content}
                </div>
              );
            })}
            {items.length > 4 && <p className="muted">and {items.length - 4} more</p>}
          </li>
        );
      })}
    </ol>
  );
}
