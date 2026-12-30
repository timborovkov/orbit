import { type ReactNode, Suspense } from 'react';

import { ConsoleNav, ConsoleNavPlaceholder } from '@/app/console-nav';
import { env } from '@/lib/env';
import { getConsoleHeader } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';

async function Navigation() {
  const { email, pendingApprovalCount, agents, hasAgents } = await getConsoleHeader();
  const authDisabled = env().AUTH_DISABLED;
  return (
    <>
      <ConsoleNav
        email={email}
        pendingApprovalCount={pendingApprovalCount}
        agents={agents}
        hasAgents={hasAgents}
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
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Suspense fallback={<ConsoleNavPlaceholder />}>
        <Navigation />
      </Suspense>
      <div className="console-content">{children}</div>
    </div>
  );
}
