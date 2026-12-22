import Link from 'next/link';

import { EmailDraftReview } from '@/app/email-draft-review';
import { KnowledgeCitations } from '@/app/knowledge-citations';
import { MemoryCitations } from '@/app/memory-citations';
import { SaveEmailCaseForm } from '@/app/save-evaluation-case-form';
import { Button } from '@/components/ui/button';
import { formatUtcTimestamp } from '@/lib/format';
import type { getEmailInbox } from '@/lib/server/email-queries';

type Inbox = Awaited<ReturnType<typeof getEmailInbox>>;
type InboxUrl = (thread: string | undefined, threadPage?: number, messagePage?: number) => string;

function MailboxSummary({ agentId, mailbox }: Pick<Inbox, 'mailbox'> & { agentId: string }) {
  return (
    <section className="email-mailbox" aria-labelledby="mailbox-summary-heading">
      <div>
        <h2 id="mailbox-summary-heading">Email</h2>
        <p className="muted">
          {mailbox?.enabled ? (
            <>
              Mail to <span className="email-address">{mailbox.address}</span> arrives here.
            </>
          ) : (
            'Email is switched off, so nothing new arrives.'
          )}
        </p>
      </div>
      <Button variant="outline" asChild>
        <Link href={`/agents/${agentId}?tab=email-channel`}>Email settings</Link>
      </Button>
    </section>
  );
}

function ThreadList({ inbox, page, inboxUrl }: { inbox: Inbox; page: number; inboxUrl: InboxUrl }) {
  return (
    <section aria-labelledby="email-threads-heading">
      <h2 id="email-threads-heading">Threads</h2>
      {!inbox.threads.length && <p className="muted">No email received yet.</p>}
      {inbox.threads.length > 0 && (
        <ul className="email-thread-list">
          {inbox.threads.map((thread) => (
            <li key={thread.id}>
              <Link
                href={inboxUrl(thread.id) + '#email-thread-heading'}
                aria-current={thread.id === inbox.selectedId ? 'true' : undefined}
              >
                <strong>{thread.subject || '(No subject)'}</strong>
                <span className="muted">{thread.sender}</span>
                <time className="muted" dateTime={thread.receivedAt.toISOString()}>
                  {formatUtcTimestamp(thread.receivedAt)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || inbox.hasOlderThreads) && (
        <nav className="email-pagination" aria-label="Thread pages">
          {page > 1 && (
            <Button variant="outline" asChild>
              <Link href={inboxUrl(undefined, page - 1)}>Newer threads</Link>
            </Button>
          )}
          {inbox.hasOlderThreads && (
            <Button variant="outline" asChild>
              <Link href={inboxUrl(undefined, page + 1)}>Older threads</Link>
            </Button>
          )}
        </nav>
      )}
    </section>
  );
}

function SendOutcome({
  outcome,
}: {
  outcome: NonNullable<Inbox['messages'][number]['sendOutcome']>;
}) {
  return (
    <section className="email-send-outcome" aria-label="Send outcome">
      <h4>Send outcome</h4>
      <p>
        <span className="state-label">{outcome.label}</span>
        {outcome.providerMessageId && (
          <span className="muted email-provider-id"> · {outcome.providerMessageId}</span>
        )}
      </p>
      {outcome.reason && <p className="muted">{outcome.reason}</p>}
    </section>
  );
}

function SelectedThread({
  agentId,
  inbox,
  page,
  messagePage,
  inboxUrl,
}: {
  agentId: string;
  inbox: Inbox;
  page: number;
  messagePage: number;
  inboxUrl: InboxUrl;
}) {
  if (!inbox.selectedId) return null;
  return (
    <section aria-labelledby="email-thread-heading">
      <h2 id="email-thread-heading">Thread</h2>
      {(messagePage > 1 || inbox.hasOlderMessages) && (
        <nav className="email-pagination" aria-label="Message pages">
          {messagePage > 1 && (
            <Button variant="outline" asChild>
              <Link href={inboxUrl(inbox.selectedId, page, messagePage - 1)}>Newer messages</Link>
            </Button>
          )}
          {inbox.hasOlderMessages && (
            <Button variant="outline" asChild>
              <Link href={inboxUrl(inbox.selectedId, page, messagePage + 1)}>Older messages</Link>
            </Button>
          )}
        </nav>
      )}
      {inbox.messages.map((message) => (
        <article className="email-message" id={`message-${message.id}`} key={message.id}>
          <header className="email-message-heading">
            <div>
              <h3>{message.subject || '(No subject)'}</h3>
              <p className="muted">
                {message.sender} ·{' '}
                <time dateTime={message.receivedAt.toISOString()}>
                  {formatUtcTimestamp(message.receivedAt)}
                </time>
              </p>
            </div>
            <span className="state-label">{message.status}</span>
          </header>
          {message.senderAuthentication === 'fail' && (
            <p className="email-unverified" role="note">
              Unverified sender. The sending domain’s checks failed, so this may not be from the
              address shown.
            </p>
          )}
          {message.personId && (
            <Link className="person-source-link" href={`/people/${message.personId}`}>
              View sender in People
            </Link>
          )}
          {!!message.body && <p className="preserve-text">{message.body}</p>}
          {message.detail && <p className="muted">{message.detail}</p>}
          {message.review?.status === 'pending' && message.review.draft !== null && (
            <section className="email-draft">
              <EmailDraftReview
                agentId={agentId}
                intentId={message.review.intentId}
                initialDraft={message.review.draft}
              />
              {message.draft && (
                <>
                  <KnowledgeCitations agentId={agentId} sources={message.draft.sources} />
                  <MemoryCitations agentId={agentId} references={message.draft.memories} />
                </>
              )}
            </section>
          )}
          {message.review?.status !== 'pending' && (message.review?.draft ?? message.draft) && (
            <section className="email-draft">
              <h4>Reply draft</h4>
              <p className="preserve-text">
                {message.review?.draft ?? message.draft?.answer ?? ''}
              </p>
              {message.draft && (
                <>
                  <KnowledgeCitations agentId={agentId} sources={message.draft.sources} />
                  <MemoryCitations agentId={agentId} references={message.draft.memories} />
                </>
              )}
            </section>
          )}
          {message.sendOutcome && <SendOutcome outcome={message.sendOutcome} />}
          {!!message.body && (
            <SaveEmailCaseForm
              agentId={agentId}
              messageId={message.id}
              input={message.body}
              defaultTitle={message.subject || message.body.slice(0, 80)}
            />
          )}
        </article>
      ))}
    </section>
  );
}

export function EmailInbox({
  agentId,
  inbox,
  page,
  messagePage,
}: {
  agentId: string;
  inbox: Inbox;
  page: number;
  messagePage: number;
}) {
  const inboxUrl: InboxUrl = (thread, threadPage = page, messages = 1) => {
    const query = new URLSearchParams({ tab: 'email' });
    if (thread) query.set('emailThread', thread);
    if (threadPage > 1) query.set('emailPage', String(threadPage));
    if (messages > 1) query.set('messagePage', String(messages));
    return `/agents/${agentId}?${query}`;
  };

  return (
    <div className="email-inbox">
      <MailboxSummary agentId={agentId} mailbox={inbox.mailbox} />
      <ThreadList inbox={inbox} page={page} inboxUrl={inboxUrl} />
      <SelectedThread
        agentId={agentId}
        inbox={inbox}
        page={page}
        messagePage={messagePage}
        inboxUrl={inboxUrl}
      />
    </div>
  );
}
