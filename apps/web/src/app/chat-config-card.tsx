'use client';

import { useActionState } from 'react';

import { reviewChatConfig } from '@/actions/admin-chat';
import { Button } from '@/components/ui/button';
import type { ChatConfigReview } from '@/lib/runtime/chat-config-proposal';

export function ChatConfigCard({
  agentId,
  turnId,
  version,
  currentVersion,
  changes,
  review,
}: {
  agentId: string;
  turnId: string;
  version: number;
  currentVersion: number;
  changes: { field: string; label: string; before: string; after: string }[];
  review?: ChatConfigReview;
}) {
  const [error, submit, pending] = useActionState(reviewChatConfig, '');
  const stale = currentVersion !== version;
  return (
    <article
      aria-label="Proposed configuration change"
      className="mt-3 grid w-full min-w-0 gap-4 rounded-lg border border-border p-4"
    >
      <h2 className="text-base font-semibold">Proposed configuration change</h2>
      {changes.map(({ field, label, before, after }) => (
        <div key={field} className="grid min-w-0 gap-2">
          <h3 className="font-medium">{label}</h3>
          <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
            <div className="min-w-0 rounded-md border border-border p-3">
              <dt className="muted">Before · v{version}</dt>
              <dd className="mt-1 whitespace-pre-wrap wrap-anywhere">{before || <em>Empty</em>}</dd>
            </div>
            <div className="min-w-0 rounded-md border border-border bg-secondary p-3">
              <dt>Proposed</dt>
              <dd className="mt-1 whitespace-pre-wrap wrap-anywhere">{after || <em>Empty</em>}</dd>
            </div>
          </dl>
        </div>
      ))}
      {review ? (
        <p role="status">
          {review.status === 'applied'
            ? `Approved and saved as v${review.version}.`
            : 'Proposal dismissed.'}
        </p>
      ) : (
        <form action={submit} className="grid gap-2">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="turnId" value={turnId} />
          {stale && (
            <p>Configuration v{currentVersion} is now active. Ask for an updated proposal.</p>
          )}
          <div className="flex flex-wrap gap-2">
            {!stale && (
              <Button name="decision" value="approve" type="submit" disabled={pending}>
                Approve and save v{version + 1}
              </Button>
            )}
            <Button
              name="decision"
              value="dismiss"
              type="submit"
              variant="outline"
              disabled={pending}
            >
              Dismiss
            </Button>
          </div>
          {pending && <p role="status">Saving review…</p>}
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
