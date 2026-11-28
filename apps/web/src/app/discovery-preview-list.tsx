import { ExternalLink } from '@/components/external-link';
import type { DiscoveryPreviewPost } from '@/lib/server/discovery-preview';

export function DiscoveryPreviewList({ preview }: { preview: DiscoveryPreviewPost[] }) {
  return (
    <div className="discovery-preview" aria-live="polite">
      <h3>Preview (not saved)</h3>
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
                  <span>{post.authorUsername ? `@${post.authorUsername}` : post.id}</span>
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
                  <ExternalLink href={`https://x.com/i/web/status/${post.id}`}>
                    Open on X
                  </ExternalLink>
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
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
