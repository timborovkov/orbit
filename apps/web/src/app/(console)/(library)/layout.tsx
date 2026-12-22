import type { ReactNode } from 'react';

import { PageHeading } from '@/components/page-heading';
import { SegmentLinks } from '@/components/segment';

/** What agents can share: documents, skills and connected tools. */
export default function LibraryLayout({ children }: { children: ReactNode }) {
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <PageHeading title="Library" />
      <SegmentLinks
        label="Library"
        items={[
          { href: '/knowledge', label: 'Knowledge' },
          { href: '/skills', label: 'Skills' },
          { href: '/mcp', label: 'Connected tools' },
        ]}
      />
      {children}
    </main>
  );
}
