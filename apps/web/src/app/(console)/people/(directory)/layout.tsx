import type { ReactNode } from 'react';

import { AddPerson } from '@/app/person-panels';
import { PageHeading } from '@/components/page-heading';
import { SegmentLinks } from '@/components/segment';

/** Everyone the agents know, and whom they want to bring together. */
export default function PeopleLayout({ children }: { children: ReactNode }) {
  return (
    <main className="workspace-main people-workspace" id="main" tabIndex={-1}>
      <PageHeading title="People" action={<AddPerson />} />
      <SegmentLinks
        label="People"
        items={[
          { href: '/people', label: 'Everyone' },
          { href: '/people/introductions', label: 'Introductions' },
        ]}
      />
      {children}
    </main>
  );
}
