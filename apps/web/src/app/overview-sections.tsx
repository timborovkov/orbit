import { LoadingStatus } from '@/app/loading-status';

export function OverviewSkeleton() {
  return (
    <>
      <LoadingStatus>Loading…</LoadingStatus>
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
