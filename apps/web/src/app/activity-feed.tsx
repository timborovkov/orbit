'use client';

import type { ReactNode } from 'react';

import Link from 'next/link';

import {
  Bot,
  Globe,
  ListTree,
  Mail,
  Megaphone,
  MessageCircle,
  PencilLine,
  UserRound,
  Wrench,
} from 'lucide-react';

import { clockTime, dayKey, dayName, fullTime, useNow, useTimeZone } from '@/app/viewer-clock';
import { ExternalLink } from '@/components/external-link';
import type { FeedDetail, FeedIcon, FeedItem, FeedStep } from '@/lib/activity-feed';

const icons: Record<FeedIcon, typeof Mail> = {
  mail: Mail,
  message: MessageCircle,
  post: Megaphone,
  person: UserRound,
  browser: Globe,
  tool: Wrench,
  administrator: PencilLine,
  orbit: Bot,
  steps: ListTree,
};

/** What an agent did and what reached it, newest first, under the day it happened. */
export function ActivityFeed({ items, label }: { items: FeedItem[]; label: string }) {
  const now = useNow();
  const timeZone = useTimeZone();
  const days = [...Map.groupBy(items, (item) => dayKey(Date.parse(item.at), timeZone))];
  return (
    <div className="feed" role="region" aria-label={label}>
      {days.map(([day, list]) => {
        const at = Date.parse(list[0].at);
        return (
          <section key={day} aria-label={dayName(at, now, timeZone, false)}>
            <h2 className="feed-day">{dayName(at, now, timeZone, false)}</h2>
            <ul className="group-surface" role="list">
              {list.map((item) => (
                <li key={item.id}>
                  <FeedLine item={item} timeZone={timeZone} />
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function FeedLine({ item, timeZone }: { item: FeedItem; timeZone: string }) {
  const Icon = icons[item.icon];
  const at = Date.parse(item.at);
  return (
    <details id={item.anchor} className="feed-item" data-quiet={Boolean(item.turns)}>
      <summary>
        <Icon size={16} aria-hidden="true" />
        <span className="feed-line">
          <span className="feed-title">{item.title}</span>
          {item.text && <span className="feed-text">{item.text}</span>}
        </span>
        {item.outcome && (
          <span className="state-label" data-tone={item.outcome.tone}>
            {item.outcome.label}
          </span>
        )}
        <time dateTime={item.at} title={fullTime(at, timeZone)}>
          {clockTime(at, timeZone)}
        </time>
      </summary>
      <div className="feed-open">
        {item.turns ? (
          item.turns.map((turn) => (
            <div key={turn.seq} id={turn.anchor} className="feed-turn">
              {turn.text && <p className="feed-full">{turn.text}</p>}
              {turn.steps.length > 0 && (
                <ul role="list" aria-label="Steps">
                  {turn.steps.map((step) => (
                    <li key={step.id}>
                      <Step step={step} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))
        ) : (
          <>
            {item.text && <p className="feed-full">{item.text}</p>}
            {item.why && (
              <p className="muted">
                <strong>Why</strong> {item.why}
              </p>
            )}
            {item.notes?.map((note) => (
              <p key={note} className="muted">
                {note}
              </p>
            ))}
            {item.measures?.map((measure) => (
              <p key={measure} className="muted">
                {measure}
              </p>
            ))}
            {Boolean(item.links?.length) && (
              <p className="feed-links">
                {item.links?.map(({ label, href, external }) =>
                  external ? (
                    <ExternalLink key={href} className="person-source-link" href={href}>
                      {label}
                    </ExternalLink>
                  ) : (
                    <Link key={href} className="person-source-link" href={href}>
                      {label}
                    </Link>
                  ),
                )}
              </p>
            )}
            {Boolean(item.details?.length) && (
              <details className="feed-details">
                <summary>Details</summary>
                <Details details={item.details ?? []} />
              </details>
            )}
          </>
        )}
      </div>
    </details>
  );
}

function Step({ step }: { step: FeedStep }) {
  return (
    <>
      <details className="feed-details">
        <summary>
          <span className="feed-text">{step.title}</span>
          {step.failed && (
            <span className="state-label" data-tone="problem">
              Failed
            </span>
          )}
        </summary>
        <Details details={step.details} />
      </details>
      {step.sources.length > 0 && (
        <ul className="feed-sources" role="list" aria-label="Sources">
          {step.sources.map(({ title, url }) => (
            <li key={url ?? title}>
              {url ? <ExternalLink href={url}>{title}</ExternalLink> : title}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Details({ details }: { details: FeedDetail[] }): ReactNode {
  return details.map(({ label, text }) => (
    <div key={label} className="feed-detail">
      <p>{label}</p>
      <pre
        // A long text scrolls, so the keyboard has to reach it.
        tabIndex={0}
        aria-label={label}
      >
        {text}
      </pre>
    </div>
  ));
}
