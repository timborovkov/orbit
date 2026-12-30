import { and, desc, eq, gte, isNotNull } from 'drizzle-orm';

import { type BrowserSiteKey, browserSites, isBrowserSite } from '@/lib/browser/sites';
import { type Db, db, type Tx } from '@/lib/db';
import { extractEmailAddress } from '@/lib/runtime/email/headers';
import { browserAccounts, emailMessages } from '@/lib/schema';

function senderDomain(sender: string) {
  return extractEmailAddress(sender)?.split('@')[1]?.toLowerCase() ?? null;
}

/** Log-in wording in a subject: what a parent domain's log-in mail says and its other mail does not. */
const logInSubject =
  /\b(?:codes?|passcode|verification|verify|sign[- ]?in|log[- ]?in|one[- ]time|two[- ]factor|2fa)\b/i;

function fromSite(site: BrowserSiteKey, sender: string, subject: string) {
  const domain = senderDomain(sender);
  if (!domain) return false;
  if (isBrowserSite(site))
    return browserSites[site].codeSenders.some(
      (owner) => domain === owner || domain.endsWith('.' + owner),
    );
  // An added site mails from its own domain or a subdomain. The domain it belongs to, such as
  // example.com for forum.example.com, is also where people write from, so its mail counts
  // only when the subject is about logging in.
  if (domain === site || domain.endsWith('.' + site)) return true;
  return site.endsWith('.' + domain) && logInSubject.test(subject);
}

function mailText(subject: string, body: string) {
  return `${subject}\n${body.replace(/<[^>]+>/g, ' ')}`;
}

/** A code the message names as one: a verification, confirmation or log-in code. */
function labelledCode(text: string) {
  const labelled = text.match(
    /(?:code|verification|confirm|one[- ]time|log[- ]?in)[^\d\n]{0,40}\b([A-Z0-9]{5,8})\b/i,
  );
  return labelled?.[1] && /\d/.test(labelled[1]) ? labelled[1] : null;
}

/** Pull a one-time code out of a log-in email's subject or text. */
export function extractLoginCode(subject: string, body: string) {
  const text = mailText(subject, body);
  return labelledCode(text) ?? text.match(/\b(\d{6})\b/)?.[1] ?? null;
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
    if (!fromSite(site, row.sender, row.subject)) continue;
    const code = extractLoginCode(row.subject, row.body ?? '');
    if (code) return code;
  }
  return null;
}

interface LoginMail {
  sender: string;
  subject: string;
  body: string | null;
}

/**
 * Log-in mail for an agent's own site account is not a conversation to answer. X and Reddit
 * mail from their own mail domains; an added site's domain may also be where people write
 * from, so only its messages that carry a log-in code are skipped.
 */
export async function loginMail(tx: Tx | Db, agentId: string) {
  const accounts = await tx
    .select({ site: browserAccounts.site })
    .from(browserAccounts)
    .where(eq(browserAccounts.agentId, agentId));
  return (message: LoginMail) =>
    accounts.find(
      ({ site }) =>
        fromSite(site, message.sender, message.subject) &&
        (isBrowserSite(site) || labelledCode(mailText(message.subject, message.body ?? ''))),
    );
}

export async function browserLoginEmailSkip(tx: Tx, agentId: string, message: LoginMail) {
  const account = (await loginMail(tx, agentId))(message);
  return account
    ? `Account email from ${isBrowserSite(account.site) ? browserSites[account.site].label : account.site} for the agent’s browser log-in.`
    : null;
}
