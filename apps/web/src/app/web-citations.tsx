import { ExternalLink } from '@/components/external-link';

interface WebSource {
  id: number;
  url: string;
  title: string;
  excerpt: string;
}

export function WebCitations({ sources }: { sources: WebSource[] }) {
  if (!sources.length) return null;
  return (
    <ul className="knowledge-citations" aria-label="Web sources">
      {sources.map((source) => (
        <li key={source.url}>
          <strong>
            [{source.id}]{' '}
            <ExternalLink className="knowledge-source-link" href={source.url}>
              {source.title || source.url}
            </ExternalLink>
          </strong>
          <blockquote className="preserve-text">{source.excerpt}</blockquote>
        </li>
      ))}
    </ul>
  );
}
