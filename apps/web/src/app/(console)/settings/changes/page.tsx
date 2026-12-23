import Link from 'next/link';

import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { ListPages } from '@/components/list-pages';
import { ListRow, ListRows } from '@/components/list-row';
import { PageHeading } from '@/components/page-heading';
import { listChanges } from '@/lib/server/change-queries';

export const dynamic = 'force-dynamic';

export default async function ChangesPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; exact?: string }>;
}) {
  const search = await searchParams;
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const exact = search.exact === '1';
  const { changes, more } = await listChanges(page, exact);
  const href = (number: number, records: boolean) => {
    const query = new URLSearchParams();
    if (number > 1) query.set('page', String(number));
    if (records) query.set('exact', '1');
    return `/settings/changes${query.size ? `?${query.toString()}` : ''}`;
  };
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <PageHeading title="Recent changes" trail={[{ href: '/settings', label: 'Settings' }]} />
        {changes.length > 0 ? (
          <ListRows label="Recent changes">
            {changes.map((change) => (
              <li key={change.id}>
                <ListRow
                  title={exact ? change.record : change.words}
                  note={change.actor}
                  state={<Moment at={change.createdAt.toISOString()} />}
                  action={null}
                />
              </li>
            ))}
          </ListRows>
        ) : (
          <EmptyState>Nothing changed yet.</EmptyState>
        )}
        <ListPages
          label="Pages of changes"
          page={page}
          more={more}
          href={(number) => href(number, exact)}
        />
        {(changes.length > 0 || !exact) && (
          <p className="list-more">
            <Link href={href(1, !exact)}>
              {exact ? 'Show them in plain words' : 'Show the exact records and sign-ins'}
            </Link>
          </p>
        )}
      </main>
    </Clock>
  );
}
