import { LoadingStatus } from '@/app/loading-status';

export function ContentListSkeleton({
  label = 'Loading…',
  rows = 4,
}: {
  label?: string;
  rows?: number;
}) {
  return (
    <div className="content-skeleton">
      <div className="content-skeleton-heading">
        <span className="overview-placeholder w-32" aria-hidden="true" />
        <LoadingStatus>{label}</LoadingStatus>
      </div>
      <ul className="content-skeleton-list" aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <li key={index} className="content-skeleton-row">
            <span className="overview-placeholder w-16" />
            <span className="overview-placeholder w-full" />
            <span className="overview-placeholder w-20" />
          </li>
        ))}
      </ul>
    </div>
  );
}

function FormSkeleton({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="content-skeleton">
      <div className="content-skeleton-heading">
        <span className="overview-placeholder w-40" aria-hidden="true" />
        <LoadingStatus>{label}</LoadingStatus>
      </div>
      <div className="content-skeleton-form" aria-hidden="true">
        {[0, 1, 2].map((row) => (
          <div key={row} className="content-skeleton-field">
            <span className="overview-placeholder w-24" />
            <span className="overview-placeholder content-skeleton-control" />
          </div>
        ))}
        <div className="content-skeleton-actions">
          <span className="overview-placeholder w-28" />
        </div>
      </div>
    </div>
  );
}

export function ConsolePageSkeleton({
  titleWidth = 'w-32',
  kind = 'list',
}: {
  titleWidth?: string;
  kind?: 'list' | 'form';
}) {
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="page-header" aria-hidden="true">
        <span className={`overview-placeholder ${titleWidth} content-skeleton-title`} />
      </div>
      {kind === 'form' ? <FormSkeleton /> : <ContentListSkeleton />}
    </main>
  );
}
