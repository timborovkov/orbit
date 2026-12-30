'use client';

import { useActionState } from 'react';

import { reviewChatConfig } from '@/actions/admin-chat';
import { Button } from '@/components/ui/button';
import type { SessionLogProposal } from '@/lib/server/session-queries';

export function ChatConfigCard({
  agentId,
  currentVersion,
  proposal: { id, version, changes, review },
}: {
  agentId: string;
  currentVersion: number;
  proposal: SessionLogProposal;
}) {
  const [error, submit, pending] = useActionState(reviewChatConfig, '');
  const stale = currentVersion !== version;
  return (
    <article aria-label="Suggested change" className="chat-suggestion">
      <h2>Suggested change to its brief</h2>
      {changes.map(({ field, label, before, after }) => (
        <section key={field}>
          <h3>{label}</h3>
          <dl>
            <div>
              <dt>Now</dt>
              <dd>{before || <em>Empty</em>}</dd>
            </div>
            <div data-new>
              <dt>Suggested</dt>
              <dd>{after || <em>Empty</em>}</dd>
            </div>
          </dl>
        </section>
      ))}
      {review ? (
        <p role="status" className="muted">
          {review.status === 'applied' ? 'Approved and saved.' : 'Dismissed.'}
        </p>
      ) : (
        <form action={submit}>
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="proposalId" value={id} />
          {stale && <p>The brief has changed since. Ask for a new suggestion.</p>}
          <div className="chat-suggestion-actions">
            {!stale && (
              <Button name="decision" value="approve" type="submit" size="sm" disabled={pending}>
                Approve and save
              </Button>
            )}
            <Button
              name="decision"
              value="dismiss"
              type="submit"
              size="sm"
              variant="outline"
              disabled={pending}
            >
              Dismiss
            </Button>
          </div>
          {pending && <p role="status">Saving…</p>}
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
        </form>
      )}
    </article>
  );
}
