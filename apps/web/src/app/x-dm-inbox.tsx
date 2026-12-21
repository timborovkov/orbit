import Link from 'next/link';

import { reviewDm } from '@/actions/x-dm';
import { WorkspaceForm } from '@/app/workspace-form';
import { Textarea } from '@/components/ui/textarea';
import { dmFooter } from '@/lib/runtime/x/dm/input';
import type { getDmInbox } from '@/lib/server/x-dm';

export function DmInbox({
  agentId,
  inbox,
  username,
  canApprove,
  page,
  messagesPage,
}: {
  agentId: string;
  inbox: Awaited<ReturnType<typeof getDmInbox>>;
  username?: string;
  canApprove: boolean;
  page: number;
  messagesPage: number;
}) {
  const href = (thread: string | undefined, p = page, m = 1) =>
    '/agents/' +
    agentId +
    '?tab=x-dms&dmPage=' +
    p +
    '&dmMessagePage=' +
    m +
    (thread ? '&dmThread=' + thread : '');
  return (
    <section className="dm-inbox space-y-4">
      <h2>X DMs{username ? ' · @' + username : ''}</h2>
      {!inbox.threads.length && (
        <p>
          No conversations on this page.{' '}
          <Link href={'/agents/' + agentId + '?tab=access&access=approvals'}>
            X account settings
          </Link>
        </p>
      )}
      <nav aria-label="DM conversations" className="dm-conversations">
        {inbox.threads.map((t) => (
          <Link
            key={t.id}
            aria-current={t.id === inbox.selected ? 'page' : undefined}
            className="button button-outline"
            href={href(t.id)}
          >
            {t.peer}
            {t.opted_out ? ' · Opted out' : ''}
          </Link>
        ))}
      </nav>
      {page > 1 && <Link href={href(undefined, page - 1)}>Previous conversations</Link>}{' '}
      {inbox.moreThreads && <Link href={href(undefined, page + 1)}>More conversations</Link>}
      {inbox.threads
        .filter((t) => t.id === inbox.selected)
        .map((t) => (
          <Link
            className="underline"
            key={t.id}
            href={'/people/' + t.person_id + '?agent=' + agentId}
          >
            View {t.peer} in People
          </Link>
        ))}
      {inbox.moreMessages && (
        <Link href={href(inbox.selected, page, messagesPage + 1)}>Older messages</Link>
      )}
      {inbox.messages.map((m) => (
        <article
          id={m.intent_id ? 'dm-' + m.intent_id : undefined}
          className="dm-message space-y-2 break-words"
          key={m.id}
        >
          <p className="library-meta">
            {m.self ? 'Sent' : 'Received'} ·{' '}
            {new Date(m.occurred_at).toISOString().slice(0, 16).replace('T', ' ')} UTC · {m.status}
          </p>
          <p className="whitespace-pre-wrap">{m.body}</p>
          {m.draft && (
            <>
              <strong>Reply draft</strong>
              <p className="whitespace-pre-wrap">{m.draft}</p>
            </>
          )}
          {m.provider_id && <p>X message ID {m.provider_id}</p>}
          {m.reason && <p>{m.reason}</p>}
          {m.intent_id && m.status === 'pending' && (
            <div>
              <WorkspaceForm
                action={reviewDm}
                variant="default"
                label="Approve and queue"
                disabled={!canApprove || !m.can_review}
              >
                <DmReviewFields
                  agentId={agentId}
                  intentId={m.intent_id}
                  threadId={m.thread_id}
                  decision="approved"
                />
                <label htmlFor={'draft-' + m.id}>Edit reply</label>
                <Textarea
                  id={'draft-' + m.id}
                  name="draft"
                  required
                  maxLength={8000}
                  defaultValue={m.draft?.replace(/\s*Reply STOP to opt out\.$/, '')}
                />
                <p>{dmFooter}</p>
              </WorkspaceForm>
              <WorkspaceForm action={reviewDm} variant="destructive" label="Reject draft">
                <DmReviewFields
                  agentId={agentId}
                  intentId={m.intent_id}
                  threadId={m.thread_id}
                  decision="rejected"
                />
              </WorkspaceForm>
            </div>
          )}
        </article>
      ))}
      {messagesPage > 1 && (
        <Link href={href(inbox.selected, page, messagesPage - 1)}>Newer messages</Link>
      )}
    </section>
  );
}

function DmReviewFields({
  agentId,
  intentId,
  threadId,
  decision,
}: {
  agentId: string;
  intentId: string;
  threadId: string;
  decision: string;
}) {
  return (
    <>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="intentId" value={intentId} />
      <input type="hidden" name="threadId" value={threadId} />
      <input type="hidden" name="decision" value={decision} />
    </>
  );
}
