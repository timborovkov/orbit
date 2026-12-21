import { and, desc, eq, gte, isNotNull } from 'drizzle-orm';

import { type BrowserSiteKey, browserSites, isBrowserSite } from '@/lib/browser/sites';
import { db, type Tx } from '@/lib/db';
import { extractEmailAddress } from '@/lib/runtime/email/headers';
import { browserAccounts, emailMessages } from '@/lib/schema';

function senderDomain(sender: string) {
  return extractEmailAddress(sender)?.split('@')[1]?.toLowerCase() ?? null;
}

function fromSite(site: BrowserSiteKey, sender: string) {
  const domain = senderDomain(sender);
  // An added site's codes come from its own domain.
  const senders = isBrowserSite(site) ? browserSites[site].codeSenders : [site];
  return Boolean(
    domain && senders.some((owner) => domain === owner || domain.endsWith('.' + owner)),
  );
}

/** Pull a one-time code out of a log-in email's subject or text. */
export function extractLoginCode(subject: string, body: string) {
  const text = `${subject}\n${body.replace(/<[^>]+>/g, ' ')}`;
  const labelled = text.match(
    /(?:code|verification|confirm|one[- ]time|log[- ]?in)[^\d\n]{0,40}\b([A-Z0-9]{5,8})\b/i,
  );
  if (labelled?.[1] && /\d/.test(labelled[1])) return labelled[1];
  return text.match(/\b(\d{6})\b/)?.[1] ?? null;
}

/** The newest code a site emailed to this agent since `since`, if any. */
export async function latestLoginCode(agentId: string, site: BrowserSiteKey, since: Date) {
  const rows = await db()
    .select({
      sender: emailMessages.sender,
      subject: emailMessages.subject,
      body: emailMessages.body,
    })
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.agentId, agentId),
        gte(emailMessages.receivedAt, since),
        isNotNull(emailMessages.body),
      ),
    )
    .orderBy(desc(emailMessages.receivedAt))
    .limit(20);
  for (const row of rows) {
    if (!fromSite(site, row.sender)) continue;
    const code = extractLoginCode(row.subject, row.body ?? '');
    if (code) return code;
  }
  return null;
}

/** Log-in mail for an agent's own site account is not a conversation to answer. */
export async function browserLoginEmailSkip(tx: Tx, agentId: string, sender: string) {
  const accounts = await tx
    .select({ site: browserAccounts.site })
    .from(browserAccounts)
    .where(eq(browserAccounts.agentId, agentId));
  const account = accounts.find(({ site }) => fromSite(site, sender));
  return account
    ? `Account email from ${isBrowserSite(account.site) ? browserSites[account.site].label : account.site} for the agent’s browser log-in.`
    : null;
}
