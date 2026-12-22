import 'server-only';

import { desc } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { readableChange } from '@/lib/readable-change';
import { agents, audit } from '@/lib/schema';

const perPage = 50;

/** What administrators and clients changed in the workspace, newest first. */
export async function listChanges(page: number) {
  await requireAdmin();
  const [rows, named] = await Promise.all([
    db()
      .select()
      .from(audit)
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
