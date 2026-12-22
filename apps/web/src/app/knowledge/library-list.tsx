'use client';

import Link from 'next/link';

import { EmptyState } from '@/components/empty-state';
import { LibraryFilter, useLibraryFilter } from '@/components/library-filter';
import { LibraryTable } from '@/components/library-table';

export function KnowledgeLibraryList({
  items,
}: {
  items: { id: string; name: string; documentCount: number; agentCount: number }[];
}) {
  const filter = useLibraryFilter();
  const visible = items.filter((library) => filter.matches(library.agentCount, [library.name]));
  return (
    <>
      <div className="library-tools">
        <LibraryFilter
          label="Search libraries"
          shown={visible.length}
          total={items.length}
          filter={filter}
        />
      </div>
      {!visible.length ? (
        <EmptyState title="No matches">Try another search or clear the filters.</EmptyState>
      ) : (
        <>
          <LibraryTable columns={['Library', 'Documents', 'Agents with access']} hasActions={false}>
            {visible.map((library) => (
              <tr key={library.id}>
                <td>
                  <Link
                    className="library-primary knowledge-source-link"
                    href={`/knowledge/${library.id}`}
                  >
                    {library.name}
                  </Link>
                </td>
                <td className="library-meta">{library.documentCount}</td>
                <td className="library-meta">{library.agentCount}</td>
              </tr>
            ))}
          </LibraryTable>
          <ul className="library-card-list">
            {visible.map((library) => (
              <li key={library.id} className="library-card">
                <div className="library-card-copy">
                  <Link
                    className="library-primary knowledge-source-link"
                    href={`/knowledge/${library.id}`}
                  >
                    {library.name}
                  </Link>
                  <p className="library-meta">
                    {library.documentCount} {library.documentCount === 1 ? 'document' : 'documents'}
                    {' · '}
                    {library.agentCount} {library.agentCount === 1 ? 'agent' : 'agents'} with access
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
