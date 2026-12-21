import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { type BrowserSiteId, isBrowserSite, normalizeHandle } from '@/lib/browser/sites';
import { BROWSER_SUBMIT } from '@/lib/browser/submit';
import type { Tx } from '@/lib/db';
import { extractEmailAddress } from '@/lib/runtime/email/headers';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { audit, doNotContact, recipientConsents, sourceEvents } from '@/lib/schema';

const xId = /^[1-9]\d{0,24}$/;
const xHandle = /^[a-z0-9_]{1,15}$/;
const redditName = /^[a-z0-9_-]{2,40}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An X handle can be all digits, so ids and handles never share a form. */
const handleKey = (site: BrowserSiteId, handle: string) => `${site}:@${normalizeHandle(handle)}`;

/** The list entry an administrator typed: an email address, an X account or a Reddit user. */
export function parseDoNotContact(value: string): { recipient: string } | { error: string } {
  const text = value.trim();
  const url = /^(?:https?:\/\/)?(?:www\.|old\.)?(x|twitter|reddit)\.com\/(.+)$/i.exec(text);
  const path = url?.[2].split(/[?#]/)[0].replace(/\/$/, '').toLowerCase();
  const reddit = /^\/?(?:u|user)\/([a-z0-9_-]+)$/i.exec(
    url ? (url[1].toLowerCase() === 'reddit' ? path! : '') : text,
  );
  if (reddit && redditName.test(reddit[1].toLowerCase()))
    return { recipient: handleKey('reddit', reddit[1]) };
  const x = url ? (url[1].toLowerCase() === 'reddit' ? null : path!) : /^@(\S+)$/.exec(text)?.[1];
  if (x && xHandle.test(x.toLowerCase())) return { recipient: handleKey('x', x) };
  const id = /^x:(\d+)$/i.exec(text)?.[1];
  if (id && xId.test(id)) return { recipient: `x:${id}` };
  const email = url ? null : extractEmailAddress(text);
  if (email) return { recipient: email };
  return { error: 'Enter an email address, an X @handle or a Reddit u/name.' };
}

type Contact = {
  type: string;
  recipients: readonly string[];
  payload?: Record<string, unknown> | null;
};

/** People a text names, whom the site then notifies. */
function mentioned(site: BrowserSiteId, text: unknown) {
  if (typeof text !== 'string') return [];
  const pattern =
    site === 'x'
      ? /(?:^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{1,15})(?![A-Za-z0-9_])/g
      : /(?:^|[^A-Za-z0-9_])u\/([A-Za-z0-9_-]{2,40})/g;
  return [...text.matchAll(pattern)].map((match) => handleKey(site, match[1]));
}

/**
 * Everyone an action reaches, as list keys. `unknownAuthor` is set when the action answers a
 * post whose author Orbit has not seen, so it cannot say who that is.
 */
async function contactKeys(tx: Tx, { type, recipients, payload }: Contact) {
  const keys = new Set<string>();
  const personIds: string[] = [];
  let unknownAuthor: BrowserSiteId | null = null;
  if (type === BROWSER_SUBMIT) {
    const { site, kind, handle, targetId, draft } = payload ?? {};
    if (!isBrowserSite(site)) return { keys, personIds, unknownAuthor };
    if (typeof handle === 'string' && !handle.startsWith('r/')) keys.add(handleKey(site, handle));
    for (const key of mentioned(site, draft)) keys.add(key);
    if ((kind === 'reply' || kind === 'like') && typeof targetId === 'string') {
      // The URL's handle is what the model wrote: X opens the post under any handle.
      const authors = await tx
        .select({
          provider: sourceEvents.provider,
          id: sourceEvents.authorId,
          handle: sourceEvents.authorUsername,
        })
        .from(sourceEvents)
        .where(
          sql`(${sourceEvents.provider} = 'browser' and ${sourceEvents.providerEventId} = ${`${site}:${targetId}`})
            or (${site} = 'x' and ${sourceEvents.provider} = 'x' and ${sourceEvents.providerEventId} = ${targetId})`,
        )
        .limit(20);
      let known = false;
      for (const author of authors) {
        if (author.handle) keys.add(handleKey(site, author.handle));
        if (author.provider === 'x' && author.id && xId.test(author.id)) keys.add(`x:${author.id}`);
        known ||= Boolean(author.handle ?? author.id);
      }
      if (!known) unknownAuthor = site;
    }
    return { keys, personIds, unknownAuthor };
  }
  for (const recipient of recipients) {
    if (uuid.test(recipient)) personIds.push(recipient);
    else if (/^x:/i.test(recipient)) {
      const account = recipient.slice(2);
      keys.add(xId.test(account) ? `x:${account}` : handleKey('x', account));
    } else {
      const email = extractEmailAddress(recipient);
      if (email) keys.add(email);
    }
  }
  if (type.startsWith('x.')) for (const key of mentioned('x', payload?.draft)) keys.add(key);
  return { keys, personIds, unknownAuthor };
}

const textArray = (values: readonly string[]) =>
  values.length
    ? sql`ARRAY[${sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      )}]::text[]`
    : sql`ARRAY[]::text[]`;

/** Add the X accounts these keys name in their other form: a handle's id and an id's handle. */
async function addXAliases(tx: Tx, keys: Set<string>) {
  const ids: string[] = [];
  const handles: string[] = [];
  for (const key of keys) {
    if (key.startsWith('x:@')) handles.push(key.slice(3));
    else if (key.startsWith('x:')) ids.push(key.slice(2));
  }
  if (!ids.length && !handles.length) return;
  const rows = await tx.execute<{ id: string | null; handle: string | null }>(sql`
    SELECT DISTINCT author_id AS id, lower(author_username) AS handle FROM source_events
    WHERE provider = 'x' AND (author_id = ANY(${textArray(ids)})
      OR lower(author_username) = ANY(${textArray(handles)}))
    UNION
    SELECT DISTINCT peer_id, lower(peer_handle) FROM x_dm_threads
    WHERE peer_id = ANY(${textArray(ids)}) OR lower(peer_handle) = ANY(${textArray(handles)})`);
  for (const { id, handle } of rows) {
    if (id && xId.test(id)) keys.add(`x:${id}`);
    if (handle) keys.add(handleKey('x', handle));
  }
}

/** Add the other accounts of anyone Orbit already knows to be the same person. */
async function addSamePerson(tx: Tx, keys: Set<string>, personIds: readonly string[]) {
  const emails = [...keys].filter((key) => !/^(?:x|reddit):/.test(key));
  const accounts = [...keys].filter((key) => /^x:\d/.test(key)).map((key) => key.slice(2));
  if (!emails.length && !accounts.length && !personIds.length) return;
  const rows = await tx.execute<{ channel: string; key: string }>(sql`
    SELECT DISTINCT other.channel, other.identity_key AS key
    FROM person_identities other
    WHERE other.channel IN ('email', 'x') AND other.person_id IN (
      SELECT person_id FROM person_identities
      WHERE (channel = 'email' AND identity_key = ANY(${textArray(emails)}))
        OR (channel = 'x' AND identity_key = ANY(${textArray(accounts)}))
        OR person_id::text = ANY(${textArray(personIds)}))`);
  for (const { channel, key } of rows) {
    if (channel === 'email') keys.add(key.toLowerCase());
    else if (xId.test(key)) keys.add(`x:${key}`);
  }
}

/**
 * Why this action must not go out: it reaches someone on the workspace's do-not-contact list
 * or, in the agent's own browser, someone who refused this agent's replies through the API.
 * Every path that authorizes, approves or dispatches an action asks here.
 */
export async function doNotContactFailure(tx: Tx, agentId: string, contact: Contact) {
  const browser = contact.type === BROWSER_SUBMIT;
  const [listed] = await tx
    .select({
      any: sql<boolean>`count(*) > 0`,
      x: sql<boolean>`count(*) filter (where ${doNotContact.recipient} like 'x:%') > 0`,
      reddit: sql<boolean>`count(*) filter (where ${doNotContact.recipient} like 'reddit:%') > 0`,
    })
    .from(doNotContact);
  if (!listed?.any && !browser) return null;
  const { keys, personIds, unknownAuthor } = await contactKeys(tx, contact);
  if (unknownAuthor && listed?.[unknownAuthor])
    return 'Orbit has not seen who wrote this post, so it cannot check the do-not-contact list. Read the post in the browser first.';
  if (!keys.size && !personIds.length) return null;
  await addXAliases(tx, keys);
  await addSamePerson(tx, keys, personIds);
  // A linked person can add an X id whose handle is the listed form.
  await addXAliases(tx, keys);
  if (!keys.size) return null;
  const all = [...keys];
  const [blocked] = await tx
    .select({ recipient: doNotContact.recipient })
    .from(doNotContact)
    .where(inArray(doNotContact.recipient, all))
    .limit(1);
  if (blocked) return 'This person is on the do-not-contact list. No agent may contact them.';
  if (!browser) return null;
  const [refused] = await tx
    .select({ recipient: recipientConsents.recipient })
    .from(recipientConsents)
    .where(
      and(
        eq(recipientConsents.agentId, agentId),
        eq(recipientConsents.scope, X_REPLY_ACTION),
        eq(recipientConsents.granted, false),
        isNull(recipientConsents.introductionId),
        inArray(recipientConsents.recipient, all),
      ),
    )
    .limit(1);
  return refused ? 'This person declined or revoked consent for this agent’s replies.' : null;
}

/** Whether an inbound sender is on the list, so an agent does not draft a reply to them. */
export async function isDoNotContact(tx: Tx, recipient: string) {
  return (await doNotContactFailure(tx, '', { type: 'inbound', recipients: [recipient] })) !== null;
}

/** Record that someone asked an agent to stop. The first request stays as the evidence. */
export async function recordOptOut(
  tx: Tx,
  optOut: { recipient: string; evidence: string; actor: string; agentId: string },
) {
  const [added] = await tx
    .insert(doNotContact)
    .values({
      ...optOut,
      recipient: optOut.recipient.toLowerCase(),
      evidence: optOut.evidence.slice(0, 500),
      source: 'opt-out',
    })
    .onConflictDoNothing()
    .returning({ recipient: doNotContact.recipient });
  if (!added) return;
  await tx.insert(audit).values({
    actor: optOut.actor,
    action: `Added ${added.recipient} to the do-not-contact list: they opted out`,
  });
}
