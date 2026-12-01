import Link from 'next/link';

import { Radio } from 'lucide-react';

import { LoadingStatus } from '@/app/loading-status';

const metrics = [
  { label: 'Total agents', href: '/agents' },
  { label: 'In shadow', href: '/agents?lifecycle=shadow' },
  { label: 'Live agents', href: '/agents?lifecycle=live' },
];

export function OverviewMetrics({ counts }: { counts?: [number, number, number] }) {
  return (
    <section
      className="fleet-banner"
      aria-label="Agent summary"
      aria-hidden={counts ? undefined : true}
    >
      <h2>
        <Radio size={16} aria-hidden="true" /> Fleet status
      </h2>
      <dl className="fleet-metrics">
        {metrics.map(({ label, href }, index) => (
          <div key={label}>
            <dt>{counts ? <Link href={href}>{label}</Link> : label}</dt>
            <dd>{counts ? counts[index] : '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function OverviewSkeleton() {
  return (
    <>
      <OverviewMetrics />
      <LoadingStatus>Loading overview…</LoadingStatus>
      <div className="content-skeleton-list" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className="content-skeleton-row">
            <span className="overview-placeholder w-40" />
          </div>
        ))}
      </div>
    </>
  );
}
