import { type ReactNode, Suspense } from 'react';

import { ConsoleNavHeader } from '@/app/console-nav-header';
import { WorkspaceHeader } from '@/app/workspace-header';
import { env } from '@/lib/env';
import { getConsoleHeader } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';

async function PendingHeader() {
  const { email, pendingApprovalCount } = await getConsoleHeader();
  const authDisabled = env().AUTH_DISABLED;
  return (
    <>
      <ConsoleNavHeader
        email={email}
        pendingApprovalCount={pendingApprovalCount}
        authDisabled={authDisabled}
      />
      {authDisabled && (
        <p className="console-local-notice" role="status">
          Authentication disabled · Local development · {email}
        </p>
      )}
    </>
  );
}

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <div className="console-shell">
      <Suspense
        fallback={<WorkspaceHeader pendingApprovalCount={0} authDisabled={env().AUTH_DISABLED} />}
      >
        <PendingHeader />
      </Suspense>
      <div className="console-content">{children}</div>
    </div>
  );
}
