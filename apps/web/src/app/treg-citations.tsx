import { z } from 'zod';

const sources = z.array(
  z.object({ id: z.number().int().positive(), operation: z.string(), excerpt: z.string() }),
);

export function TregCitations({ output }: { output: unknown }) {
  const parsed = sources.safeParse(output);
  if (!parsed.success || !parsed.data.length) return null;
  return (
    <ul className="knowledge-citations" aria-label="Treg sources">
      {parsed.data.map((source) => (
        <li key={source.id}>
          <details>
            <summary>
              [{source.id}] Treg · {source.operation}
            </summary>
            <blockquote className="preserve-text break-words">{source.excerpt}</blockquote>
          </details>
        </li>
      ))}
    </ul>
  );
}
