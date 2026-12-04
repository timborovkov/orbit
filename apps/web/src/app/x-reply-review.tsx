import Link from 'next/link';

import { z } from 'zod';

import { XReplyPreferences } from '@/app/x-reply-preferences';
import { XReplyReviewCard } from '@/app/x-reply-review-card';
import { xReplyReviewUrl } from '@/lib/runtime/x/manual-reply-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { getXReplyReviews } from '@/lib/server/manual-x-reply-reviews';
import { getXReplyPreferences } from '@/lib/server/x-reply-preferences';

export async function XReplyReviewTab({
  agentId,
  enabled,
  page,
  history,
  example,
}: {
  agentId: string;
  enabled: boolean;
  page?: string;
  history?: string;
  example?: string;
}) {
  const reviewed = history === '1';
  const [data, preferences] = await Promise.all([
    getXReplyReviews(
      agentId,
      reviewed,
      z.coerce.number().int().min(1).max(100000).safeParse(page).data ?? 1,
      z.uuid().safeParse(example).data,
    ),
    reviewed ? getXReplyPreferences(agentId) : null,
  ]);
  return (
    <XReplyReview
      agentId={agentId}
      enabled={enabled}
      data={data}
      preferences={preferences && <XReplyPreferences agentId={agentId} data={preferences} />}
    />
  );
}

function XReplyReview({
  agentId,
  enabled,
  data,
  preferences,
}: {
  agentId: string;
  enabled: boolean;
  data: Awaited<ReturnType<typeof getXReplyReviews>>;
  preferences?: React.ReactNode;
}) {
  const { history } = data;
  const href = xReplyReviewUrl(agentId);
  const listing = history ? href + '&replyHistory=1' : href;
  return (
    <section className="access-workbench space-y-4" aria-labelledby="x-reply-review-heading">
      <header className="editor-section-heading">
        <h2 id="x-reply-review-heading">X Reply Review</h2>
        <p className="muted">Edit drafts here and send them yourself on X.</p>
        {!enabled && (
          <Link href={'/agents/' + agentId + '?tab=access&access=approvals#x-account'}>
            Enable manual X reply review in X account settings
          </Link>
        )}
      </header>
      <nav className="approval-jumps" aria-label="X reply review">
        <Link href={href} aria-current={history ? undefined : 'page'}>
          Pending ({data.pending})
        </Link>
        <Link href={href + '&replyHistory=1'} aria-current={history ? 'page' : undefined}>
          Review history
        </Link>
      </nav>
      {history && preferences}
      {data.groups.length === 0 && (
        <p className="muted">{history ? 'No completed reviews.' : 'No drafts awaiting review.'}</p>
      )}
      {data.groups.map((group) => (
        <section
          key={group.postId}
          aria-label={'X post ' + group.postId}
          className="access-card rounded-lg border p-4 space-y-3"
        >
          <div className="result-section-heading flex-wrap">
            <h3>{group.author ?? 'X author'}</h3>
            <a target="_blank" rel="noreferrer" href={'https://x.com/i/web/status/' + group.postId}>
              View source post on X
            </a>
            {xPostId.safeParse(group.threadId).success && group.threadId !== group.postId && (
              <a
                target="_blank"
                rel="noreferrer"
                href={'https://x.com/i/web/status/' + group.threadId}
              >
                View original thread on X
              </a>
            )}
          </div>
          <blockquote className="preserve-text">{group.source}</blockquote>
          {group.drafts.map((draft) => (
            <XReplyReviewCard key={draft.id} agentId={agentId} draft={draft} />
          ))}
        </section>
      ))}
      {data.pages > 1 && (
        <nav className="flex flex-wrap gap-3" aria-label="X reply review pages">
          {data.page > 1 && (
            <Link href={listing + '&replyPage=' + (data.page - 1)}>Previous page</Link>
          )}
          <span className="muted">
            Page {data.page} of {data.pages}
          </span>
          {data.page < data.pages && (
            <Link href={listing + '&replyPage=' + (data.page + 1)}>Next page</Link>
          )}
        </nav>
      )}
    </section>
  );
}
