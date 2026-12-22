import Link from 'next/link';

import { ArrowUpRight, MessageSquare } from 'lucide-react';
import { z } from 'zod';

import { XReplyPreferences } from '@/app/x-reply-preferences';
import { XReplyReviewCard } from '@/app/x-reply-review-card';
import { ExternalLink } from '@/components/external-link';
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
      focusedId={example}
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
  focusedId,
}: {
  agentId: string;
  enabled: boolean;
  data: Awaited<ReturnType<typeof getXReplyReviews>>;
  preferences?: React.ReactNode;
  focusedId?: string;
}) {
  const { history } = data;
  const href = xReplyReviewUrl(agentId);
  const listing = history ? href + '&replyHistory=1' : href;
  return (
    <section
      className="access-workbench x-review-workbench"
      aria-labelledby="x-reply-review-heading"
    >
      <header className="editor-section-heading">
        <h2 id="x-reply-review-heading">X Reply Review</h2>
        <p className="muted">
          Choose a conversation, refine the reply, then post it yourself on X.
        </p>
        {!enabled && (
          <Link href={'/agents/' + agentId + '?tab=x-channel#routine-x.public-replies-heading'}>
            Choose to post replies yourself on the X page
          </Link>
        )}
      </header>
      <nav className="x-review-nav" aria-label="X reply review">
        <Link href={href} aria-current={history ? undefined : 'page'}>
          Pending <span className="x-review-count">{data.pending}</span>
        </Link>
        <Link href={href + '&replyHistory=1'} aria-current={history ? 'page' : undefined}>
          Review history
        </Link>
      </nav>
      {!history && data.pending > 0 && (
        <p className="x-review-help">
          Opening X keeps a draft pending. Come back to confirm once you’ve posted.
        </p>
      )}
      {history && preferences}
      {data.groups.length === 0 && (
        <p className="muted">{history ? 'No completed reviews.' : 'No drafts awaiting review.'}</p>
      )}
      {data.groups.map((group) => (
        <section
          key={group.postId}
          aria-label={'X post ' + group.postId}
          className="x-review-thread"
        >
          <div className="x-review-source">
            <div className="x-review-eyebrow">
              <MessageSquare size={15} aria-hidden="true" /> Source post
            </div>
            <h3>{group.author ?? 'X author'}</h3>
            <blockquote className="preserve-text">{group.source}</blockquote>
            <div className="x-review-source-links">
              <ExternalLink href={'https://x.com/i/web/status/' + group.postId}>
                View source post on X <ArrowUpRight size={14} aria-hidden="true" />
              </ExternalLink>
              {xPostId.safeParse(group.threadId).success && group.threadId !== group.postId && (
                <ExternalLink href={'https://x.com/i/web/status/' + group.threadId}>
                  View original thread on X <ArrowUpRight size={14} aria-hidden="true" />
                </ExternalLink>
              )}
            </div>
          </div>
          <div className="x-review-drafts">
            <p className="x-review-eyebrow">
              {group.drafts.length} {group.drafts.length === 1 ? 'draft' : 'drafts'} for this post
            </p>
            {group.drafts.map((draft, index) => (
              <XReplyReviewCard
                key={draft.id}
                agentId={agentId}
                draft={draft}
                number={index + 1}
                initiallyOpen={history || index === 0 || draft.id === focusedId}
              />
            ))}
          </div>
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
