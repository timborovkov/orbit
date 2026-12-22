import Link from 'next/link';

import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { ListPages } from '@/components/list-pages';
import { ListRow, ListRows } from '@/components/list-row';
import { ListSearch } from '@/components/list-search';
import { searchText } from '@/lib/library-display';
import { listPeople, personHref } from '@/lib/server/people-queries';

export const dynamic = 'force-dynamic';

export default async function PeoplePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[]; page?: string; link?: string }>;
}) {
  const search = await searchParams;
  const query = searchText(search.q);
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const linking = z.uuid().safeParse(search.link).data;
  const { people, hasOlder, linkSource } = await listPeople(query, page, linking);
  function pageHref(number: number) {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (linkSource) params.set('link', linkSource.id);
    if (number > 1) params.set('page', String(number));
    return params.size ? `/people?${params.toString()}` : '/people';
  }
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      {linkSource && (
        <div className="people-linking" role="status">
          <p>Choose who this is the same person as.</p>
          <Link href={personHref(linkSource.personId)}>Cancel</Link>
        </div>
      )}
      {(people.length > 0 || query) && (
        <ListSearch action="/people" label="Search people" query={query}>
          {linkSource && <input type="hidden" name="link" value={linkSource.id} />}
        </ListSearch>
      )}
      {people.length > 0 ? (
        <ListRows label="People">
          {people.map((person) => (
            <li key={person.id}>
              <ListRow
                href={personHref(person.id) + (linkSource ? `?link=${linkSource.id}` : '')}
                title={
                  <>
                    {person.name}
                    {person.handle && <span className="muted"> {person.handle}</span>}
                  </>
                }
                note={person.relevance}
                state={
                  <>
                    {person.sourceAgent?.name}
                    {person.sourceAgent && person.lastSeen && ', '}
                    {person.lastSeen && <Moment at={person.lastSeen} as="distance" />}
                  </>
                }
              />
            </li>
          ))}
        </ListRows>
      ) : (
        <EmptyState>
          {page > 1
            ? 'Nobody else.'
            : query
              ? `Nobody matches “${query}”.`
              : linkSource
                ? 'There is nobody else yet.'
                : 'People appear here once they write to an agent, or an agent finds them.'}
        </EmptyState>
      )}
      <ListPages label="People pages" page={page} more={hasOlder} href={pageHref} />
    </Clock>
  );
}
