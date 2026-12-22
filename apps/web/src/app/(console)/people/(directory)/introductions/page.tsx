import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { ListPages } from '@/components/list-pages';
import { ListRow, ListRows } from '@/components/list-row';
import { listIntroductions } from '@/lib/server/introduction-queries';

export default async function IntroductionsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const { page: value } = await searchParams;
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(value).data ?? 1;
  const { rows, hasOlder } = await listIntroductions(page);
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      {rows.length ? (
        <ListRows label="Introductions">
          {rows.map((row) => (
            <li key={row.id}>
              <ListRow
                href={`/people/introductions/${row.id}`}
                title={row.names.join(' and ')}
                note={`Suggested by ${row.agentName}`}
                state={
                  <>
                    {row.dismissedAt && 'Dismissed, '}
                    <Moment at={row.createdAt.toISOString()} as="distance" />
                  </>
                }
              />
            </li>
          ))}
        </ListRows>
      ) : (
        <EmptyState>
          An agent that may suggest introductions proposes here who should meet.
        </EmptyState>
      )}
      <ListPages
        label="Introduction pages"
        page={page}
        more={hasOlder}
        href={(number) => `/people/introductions${number > 1 ? `?page=${number}` : ''}`}
      />
    </Clock>
  );
}
