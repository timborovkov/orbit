import 'server-only';

import { desc, ne } from 'drizzle-orm';

import { requireAdmin, SIGN_IN_ACTION } from '@/lib/auth';
import { db } from '@/lib/db';
import { readableChange } from '@/lib/readable-change';
import { agents, audit } from '@/lib/schema';

const perPage = 50;

/** What changed in the workspace, newest first. Only the exact records include sign-ins. */
export async function listChanges(page: number, exact: boolean) {
  await requireAdmin();
  const [rows, named] = await Promise.all([
    db()
      .select()
      .from(audit)
      .where(exact ? undefined : ne(audit.action, SIGN_IN_ACTION))
      .orderBy(desc(audit.createdAt), desc(audit.id))
      .limit(perPage + 1)
      .offset((page - 1) * perPage),
    db().select({ id: agents.id, name: agents.name }).from(agents),
  ]);
  const names = new Map(named.map(({ id, name }) => [id, name]));
  return {
    changes: rows.slice(0, perPage).map(({ action, ...row }) => ({
      ...row,
      record: action,
      words: readableChange(action, names),
    })),
    more: rows.length > perPage,
  };
}
