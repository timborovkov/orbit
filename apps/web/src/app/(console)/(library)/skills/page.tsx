import { BookOpen } from 'lucide-react';

import { EmptyState } from '@/components/empty-state';
import { LibraryHeading } from '@/components/library-heading';
import { ListRows } from '@/components/list-row';
import { ListSearch } from '@/components/list-search';
import { SkillPanel } from '@/components/skill-panel';
import { matchesQuery, searchText } from '@/lib/library-display';
import { listSkills } from '@/lib/server/skills-queries';

export const dynamic = 'force-dynamic';

export default async function SkillsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [{ items }, search] = await Promise.all([listSkills(), searchParams]);
  const query = searchText(search.q);
  const visible = items.filter(({ title, name, description }) =>
    matchesQuery(query, [title, name, description]),
  );
  return (
    <>
      <LibraryHeading
        title="Skills"
        description="Instructions an agent opens when it needs them. Give them to an agent in its Brief."
        action={<SkillPanel />}
      />
      {items.length > 0 && <ListSearch action="/skills" label="Search skills" query={query} />}
      {!items.length && (
        <EmptyState icon={<BookOpen />} title="No skills yet">
          Write down once how something is done, then give it to any agent.
        </EmptyState>
      )}
      {items.length > 0 && !visible.length && <EmptyState>Nothing matches “{query}”.</EmptyState>}
      {visible.length > 0 && (
        <ListRows label="Skills">
          {visible.map(({ id, name, title, description, body, agents }) => (
            <li key={id}>
              <SkillPanel skill={{ id, name, title, description, body, agents }} />
            </li>
          ))}
        </ListRows>
      )}
    </>
  );
}
