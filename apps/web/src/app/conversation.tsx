import type { ReactNode } from 'react';

import Link from 'next/link';

import { Moment } from '@/app/moment';
import { StopContact } from '@/app/stop-contact';
import { SubpageHeading } from '@/app/subpage-heading';
import { agentLinks } from '@/lib/agent-links';

/** One conversation: who it is with, then what was said, oldest first. */
export function Conversation({
  agentId,
  title,
  about,
  personId,
  contact,
  older,
  newer,
  children,
}: {
  agentId: string;
  title: string;
  about: ReactNode;
  personId?: string | null;
  /** What to add to the do-not-contact list; left out when they are on it or unknown. */
  contact?: string;
  older?: string;
  newer?: string;
  children: ReactNode;
}) {
  return (
    <section className="conversation" aria-label={`Conversation with ${title}`}>
      <SubpageHeading
        parent={{ href: agentLinks.conversations(agentId), label: 'Conversations' }}
        title={title}
        action={contact && <StopContact contact={contact} />}
      >
        {about}
        {personId && (
          <>
            {' · '}
            <Link className="person-source-link" href={`/people/${personId}?agent=${agentId}`}>
              View in People
            </Link>
          </>
        )}
      </SubpageHeading>
      {older && <PageLink href={older}>Older messages</PageLink>}
      <div className="conversation-turns">{children}</div>
      {newer && <PageLink href={newer}>Newer messages</PageLink>}
    </section>
  );
}

function PageLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <p className="conversation-older">
      <Link className="person-source-link" href={href}>
        {children}
      </Link>
    </p>
  );
}

/** One message. The agent's stand on the right. */
export function ConversationTurn({
  id,
  who,
  at,
  own,
  state,
  text,
  children,
}: {
  id?: string;
  who: string;
  at?: string;
  own?: boolean;
  state?: { label: string; tone?: string };
  text?: string | null;
  /** Decisions, notes and details below the message. */
  children?: ReactNode;
}) {
  return (
    <article
      id={id}
      className="conversation-turn"
      data-own={own}
      tabIndex={id ? -1 : undefined}
      aria-label={own ? `Answer from ${who}` : `Message from ${who}`}
    >
      <p className="conversation-meta">
        <strong>{who}</strong>
        {at && <Moment at={at} />}
        {state && (
          <span className="state-label" data-tone={state.tone ?? 'quiet'}>
            {state.label}
          </span>
        )}
      </p>
      {text && <p className="conversation-text">{text}</p>}
      {children}
    </article>
  );
}

/** What nobody needs daily, such as sources and provider ids. */
export function ConversationDetails({ children }: { children: ReactNode }) {
  return (
    <details className="feed-details">
      <summary>Details</summary>
      <div className="conversation-details">{children}</div>
    </details>
  );
}
