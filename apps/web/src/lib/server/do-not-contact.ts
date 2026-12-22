import 'server-only';

import { count, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';

import { requireScope } from '@/lib/auth';
import { db } from '@/lib/db';
import { parseDoNotContact } from '@/lib/policy/do-not-contact';
import { requirePrincipalScope } from '@/lib/principal';
import { agents, audit, doNotContact } from '@/lib/schema';

const PAGE = 100;

/** A list key as an administrator reads it. */
function contactLabel(recipient: string, xHandles: ReadonlyMap<string, string>) {
  const [site, account] = /^(x|reddit):(.+)$/.exec(recipient)?.slice(1) ?? [];
  if (site === 'reddit') return { channel: 'Reddit', label: `u/${account.replace(/^@/, '')}` };
  if (site !== 'x') return { channel: 'Email', label: recipient };
  const handle = account.startsWith('@') ? account.slice(1) : xHandles.get(account);
  return { channel: 'X', label: handle ? `@${handle}` : `Account ${account}` };
}

/** The newest entries, or those matching `search`, with how many the list holds. */
export async function listDoNotContact(search = '') {
  await requireScope('read');
  // As typed or as shown: an address, @handle or u/name.
  const term = search
    .trim()
    .toLowerCase()
    .replace(/^(?:@|u\/)/, '');
  const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  const [rows, [total]] = await Promise.all([
    db()
      .select({
        recipient: doNotContact.recipient,
        source: doNotContact.source,
        evidence: doNotContact.evidence,
        actor: doNotContact.actor,
        agentName: agents.name,
        createdAt: doNotContact.createdAt,
      })
      .from(doNotContact)
      .leftJoin(agents, eq(agents.id, doNotContact.agentId))
      .where(
        term
          ? or(
              ilike(doNotContact.recipient, pattern),
              // An X account is listed by its id when it opted out in a message.
              sql`${doNotContact.recipient} IN (SELECT 'x:' || peer_id FROM x_dm_threads WHERE peer_handle ILIKE ${pattern})`,
            )
          : undefined,
      )
      .orderBy(desc(doNotContact.createdAt), doNotContact.recipient)
      .limit(PAGE),
    db().select({ count: count() }).from(doNotContact),
  ]);
  const ids = rows.flatMap(({ recipient }) => /^x:(\d+)$/.exec(recipient)?.[1] ?? []);
  const handles = ids.length
    ? await db().execute<{ id: string; handle: string }>(sql`
        SELECT DISTINCT ON (peer_id) peer_id AS id, peer_handle AS handle FROM x_dm_threads
        WHERE peer_handle IS NOT NULL AND peer_id IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})
        ORDER BY peer_id, updated_at DESC`)
    : [];
  const byId = new Map([...handles].map(({ id, handle }) => [id, handle]));
  return {
    entries: rows.map((row) => ({ ...row, ...contactLabel(row.recipient, byId) })),
    total: total?.count ?? 0,
  };
}

export async function countDoNotContact() {
  await requireScope('read');
  const [total] = await db().select({ count: count() }).from(doNotContact);
  return total?.count ?? 0;
}

/** Whether any of these names one person is known by is on the list. */
export async function isDoNotContact(contacts: readonly string[]) {
  await requireScope('read');
  const recipients = contacts.flatMap((contact) => {
    const parsed = parseDoNotContact(contact);
    return 'recipient' in parsed ? [parsed.recipient] : [];
  });
  if (!recipients.length) return false;
  const listed = await db()
    .select({ recipient: doNotContact.recipient })
    .from(doNotContact)
    .where(inArray(doNotContact.recipient, recipients))
    .limit(1);
  return listed.length > 0;
}

export async function addDoNotContact(actor: string, input: { contact: string; reason: string }) {
  requirePrincipalScope('operate');
  const parsed = parseDoNotContact(input.contact);
  if ('error' in parsed) return parsed;
  const { recipient } = parsed;
  return db().transaction(async (tx) => {
    const [added] = await tx
      .insert(doNotContact)
      .values({ recipient, source: 'admin', evidence: input.reason, actor })
      .onConflictDoNothing()
      .returning({ recipient: doNotContact.recipient });
    if (!added) return { error: 'This contact is already on the list.' };
    await tx
      .insert(audit)
      .values({ actor, action: `Added ${recipient} to the do-not-contact list` });
    return { recipient };
  });
}

/** Lets agents contact someone again. Their own opt-out stays in the audit log. */
export async function removeDoNotContact(actor: string, recipient: string) {
  requirePrincipalScope('admin');
  return db().transaction(async (tx) => {
    const [removed] = await tx
      .delete(doNotContact)
      .where(eq(doNotContact.recipient, recipient))
      .returning({ source: doNotContact.source });
    if (!removed) return false;
    await tx.insert(audit).values({
      actor,
      action: `Removed ${recipient} from the do-not-contact list${removed.source === 'opt-out' ? '; they had opted out' : ''}`,
    });
    return true;
  });
}
