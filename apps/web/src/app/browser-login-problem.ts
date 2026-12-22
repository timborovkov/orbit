import type { getBrowserWorkspace } from '@/lib/server/browser-queries';

type Account = Awaited<ReturnType<typeof getBrowserWorkspace>>['sites'][number]['account'];

/** The agent has a log-in, but cannot publish with it. */
export const loginProblem = (account: Account) =>
  Boolean(
    account &&
    (!account.disclosed || (account.status !== 'active' && account.status !== 'unknown')),
  );
