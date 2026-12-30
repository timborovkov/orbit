import Link from 'next/link';

import { Moment } from '@/app/moment';
import { ExternalLink } from '@/components/external-link';
import { Group } from '@/components/group';

export interface FollowUpEvent {
  id: string;
  summary: string;
  detail: string | null;
  createdAt: Date;
  dueAt: Date | null;
  channel: string | null;
  replyExcerpt: string | null;
  links: { label: string; href: string; external?: boolean }[];
}

/** Follow-ups from before the agent had an ongoing log. */
export function FollowUpHistory({ events }: { events: FollowUpEvent[] }) {
  return (
    <Group title="Follow-ups">
      <ol className="record-list">
        {events.map((event) => (
          <li key={event.id}>
            <div className="record-line">
              <span className="record-title">{event.summary}</span>
              <span className="record-end muted">
                <Moment at={event.createdAt.toISOString()} />
              </span>
            </div>
            {event.detail && <p className="muted">{event.detail}</p>}
            {event.replyExcerpt && <blockquote className="muted">{event.replyExcerpt}</blockquote>}
            {event.dueAt && (
              <p className="muted">
                {event.channel && `${event.channel} · `}due{' '}
                <Moment at={event.dueAt.toISOString()} as="sentence" />
              </p>
            )}
            {event.links.length > 0 && (
              <p className="feed-links">
                {event.links.map((link) =>
                  link.external ? (
                    <ExternalLink className="person-source-link" key={link.label} href={link.href}>
                      {link.label}
                    </ExternalLink>
                  ) : (
                    <Link className="person-source-link" key={link.label} href={link.href}>
                      {link.label}
                    </Link>
                  ),
                )}
              </p>
            )}
          </li>
        ))}
      </ol>
    </Group>
  );
}
