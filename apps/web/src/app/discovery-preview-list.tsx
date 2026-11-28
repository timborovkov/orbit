import { ArrowUpRight } from 'lucide-react';

import { ExternalLink } from '@/components/external-link';
import type { DiscoveryPreviewPost } from '@/lib/server/discovery-preview';

export function DiscoveryPreviewList({
  preview,
  message,
}: {
  preview: DiscoveryPreviewPost[];
  message?: string;
}) {
  return (
    <div className="discovery-preview" aria-live="polite">
      <div className="discovery-preview-heading">
        <h5>Test results</h5>
        {message && <p className="muted">{message}</p>}
      </div>
      {!preview.length ? (
        <p className="muted">No sample matches for this query right now.</p>
      ) : (
        <ul>
          {preview.map((post) => {
            const status = !post.filterPass
              ? 'Filtered'
              : post.relevant
                ? 'Would evaluate'
                : 'Would skip';
            return (
              <li
                key={post.id}
                data-relevant={post.filterPass && post.relevant ? true : undefined}
                data-filtered={!post.filterPass ? true : undefined}
              >
                <div className="discovery-preview-meta">
                  <strong>{post.authorUsername ? `@${post.authorUsername}` : post.id}</strong>
                  <span>
                    {
                      {
                        original: 'Original post',
                        reply: 'Reply',
                        quote: 'Quote post',
                        retweet: 'Repost',
                      }[post.postType]
                    }
                  </span>
                  <span className="state-label">{status}</span>
                </div>
                <p>{post.text}</p>
                {!post.filterPass && post.filterReasons.length > 0 && (
                  <p className="muted">Filter: {post.filterReasons.join(' ')}</p>
                )}
                {post.filterPass && post.matchedTerms.length > 0 && (
                  <p className="muted">Matched: {post.matchedTerms.join(', ')}</p>
                )}
                {post.filterPass && !post.relevant && (
                  <p className="muted">
                    Relevance: no overlap with mission or engagement criteria.
                  </p>
                )}
                <ExternalLink
                  className="discovery-post-link"
                  href={`https://x.com/i/web/status/${post.id}`}
                >
                  Open on X <ArrowUpRight size={13} aria-hidden="true" />
                </ExternalLink>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
