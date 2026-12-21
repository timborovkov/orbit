import Image from 'next/image';

import { ExternalLink } from '@/components/external-link';
import { parsePublication } from '@/lib/runtime/x/publication-input';

export function PublicationPreview({ draft }: { draft: string }) {
  const plan = parsePublication(draft, true);
  if (!plan || plan.format === 'text')
    return <blockquote className="approvals-preview">{draft}</blockquote>;
  if (plan.format === 'thread')
    return (
      <ol aria-label="Thread segments">
        {plan.segments.map((text, index) => (
          <li key={String(index) + text}>
            <blockquote className="approvals-preview">{text}</blockquote>
          </li>
        ))}
      </ol>
    );
  return (
    <div>
      {(plan.format === 'quote' || plan.format === 'repost') && (
        <ExternalLink href={'https://x.com/i/web/status/' + plan.id}>
          {plan.format === 'quote' ? 'Quoted post' : 'Post to repost'} · {plan.id}
        </ExternalLink>
      )}
      {plan.format === 'image' && (
        <figure>
          <Image
            src={plan.url}
            alt={plan.alt}
            width={480}
            height={320}
            unoptimized
            referrerPolicy="no-referrer"
            className="h-auto max-w-full"
          />
          <figcaption>Alt text · {plan.alt}</figcaption>
        </figure>
      )}
      {'text' in plan && <blockquote className="approvals-preview">{plan.text}</blockquote>}
    </div>
  );
}
