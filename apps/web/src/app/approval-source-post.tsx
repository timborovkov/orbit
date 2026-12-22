import { ChevronDown } from 'lucide-react';

import { ExternalLink } from '@/components/external-link';
import type { XThreadContext } from '@/lib/runtime/x/thread-context';

export type ApprovalPost = {
  thread?: XThreadContext;
  channel: string;
  author: string | null;
  /** The author as a stored recipient. */
  authorId?: string | null;
  href: string | null;
  text: string;
};

export function ApprovalSourcePost({ post }: { post: ApprovalPost | null }) {
  if (!post) return null;
  return (
    <div className="approval-source-post">
      <div className="approvals-proposal-context">
        {post.thread && <strong>Matched reply</strong>}
        {post.href ? (
          <ExternalLink href={post.href}>
            {post.thread ? 'Open on' : 'Their post on'} {post.channel}
          </ExternalLink>
        ) : (
          <span>Their post on {post.channel}</span>
        )}
        {post.author && <span>{post.author}</span>}
      </div>
      {post.text && <blockquote className="approvals-preview">{post.text}</blockquote>}
      {post.thread && (
        <details className="approval-thread">
          <summary>
            <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
            Reply context
            {post.thread.notes.length > 0 && <span className="state-label">Partial thread</span>}
          </summary>
          {post.thread.notes.map((note) => (
            <p className="approval-thread-note" key={note}>
              {note}
            </p>
          ))}
          {post.thread.posts.map((item) => (
            <div className="approval-thread-post" key={item.id}>
              <div className="approvals-proposal-context">
                <ExternalLink href={`https://x.com/i/web/status/${item.id}`}>
                  {item.role}
                </ExternalLink>
                <span>X user {item.author}</span>
              </div>
              <blockquote className="approvals-preview">{item.text}</blockquote>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
