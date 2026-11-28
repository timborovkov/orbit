import { ExternalLink } from '@/components/external-link';
import type { XThreadContext } from '@/lib/runtime/x/thread-context';

export type ApprovalPost = {
  thread?: XThreadContext;
  channel: string;
  author: string | null;
  href: string | null;
  text: string;
};

export function ApprovalSourcePost({ post }: { post: ApprovalPost | null }) {
  if (!post) return null;
  return (
    <div className="approval-source-post">
      <div className="approvals-proposal-context">
        {post.href ? (
          <ExternalLink href={post.href}>View original post on {post.channel}</ExternalLink>
        ) : (
          <span>Original {post.channel} post</span>
        )}
        {post.author && <span>{post.author}</span>}
      </div>
      {post.text && <blockquote className="approvals-preview">{post.text}</blockquote>}
      {post.thread && (
        <details>
          <summary>Reply context{post.thread.notes.length ? ' (partial)' : ''}</summary>
          {post.thread.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
          {post.thread.posts.map((item) => (
            <div key={item.id}>
              <ExternalLink href={`https://x.com/i/web/status/${item.id}`}>
                {item.role}
              </ExternalLink>{' '}
              · X user {item.author}
              <blockquote className="approvals-preview">{item.text}</blockquote>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
