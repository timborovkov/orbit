import Link from 'next/link';

import { memoryEvidenceHref, type MemoryRef } from '@/lib/runtime/memory/types';

export function MemoryCitations({
  agentId,
  references,
}: {
  agentId: string;
  references: MemoryRef[];
}) {
  if (!references.length) return null;
  return (
    <ul className="knowledge-citations" aria-label="Memory evidence">
      {references.map((entry, index) => (
        <li key={entry.id}>
          <Link className="memory-link" href={memoryEvidenceHref(agentId, entry)}>
            Memory evidence {index + 1}
          </Link>
        </li>
      ))}
    </ul>
  );
}
