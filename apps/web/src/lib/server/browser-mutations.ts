import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { type BrowserSiteId, browserSites } from '@/lib/browser/sites';
import { db } from '@/lib/db';
import { browserSecretSubject, forgetSiteInProfile } from '@/lib/runtime/browser/store';
import { encryptSecret } from '@/lib/runtime/secrets';
import { agents, audit, browserAccounts } from '@/lib/schema';

export type BrowserAccountInput = {
  agentId: string;
  site: BrowserSiteId;
  username: string;
  /** Public handle without @ or u/, used to recognise the agent's own and other agents' content. */
  handle: string;
  password?: string;
  /** Base32 secret or otpauth URI; empty keeps the stored one. */
  totpSecret?: string;
  removeTotp: boolean;
  disclosed: boolean;
};

export async function saveBrowserAccount(actor: string, input: BrowserAccountInput) {
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, input.agentId));
    if (!agent) return { error: 'Agent unavailable.' };
    const [current] = await tx
      .select()
      .from(browserAccounts)
      .where(and(eq(browserAccounts.agentId, input.agentId), eq(browserAccounts.site, input.site)))
      .for('update');
    if (!current && !input.password) return { error: 'Enter the account password.' };
    const id = current?.id ?? randomUUID();
    const changedLogin = !current || current.username !== input.username || Boolean(input.password);
    const values = {
      username: input.username,
      handle: input.handle,
      automationDisclosed: input.disclosed,
      updatedAt: new Date(),
      ...(input.password && {
        encryptedPassword: encryptSecret(browserSecretSubject.password(id), input.password),
      }),
      ...(input.totpSecret
        ? { encryptedTotpSecret: encryptSecret(browserSecretSubject.totp(id), input.totpSecret) }
        : input.removeTotp
          ? { encryptedTotpSecret: null }
          : {}),
      ...(changedLogin && { status: 'unknown' as const, statusDetail: null }),
    };
    if (current) await tx.update(browserAccounts).set(values).where(eq(browserAccounts.id, id));
    else
      await tx.insert(browserAccounts).values({
        id,
        agentId: input.agentId,
        site: input.site,
        encryptedPassword: values.encryptedPassword!,
        ...values,
      });
    // That site's saved cookies belong to the previous account.
    if (current && current.username !== input.username)
      await forgetSiteInProfile(tx, input.agentId, input.site);
    await tx.insert(audit).values({
      actor,
      action: `${current ? 'Updated' : 'Added'} ${browserSites[input.site].label} browser account for agent ${input.agentId}`,
    });
    return { message: `${browserSites[input.site].label} account saved.` };
  });
}

export async function removeBrowserAccount(actor: string, agentId: string, site: BrowserSiteId) {
  return db().transaction(async (tx) => {
    const removed = await tx
      .delete(browserAccounts)
      .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, site)))
      .returning({ id: browserAccounts.id });
    if (!removed.length) return { error: 'This account was already removed.' };
    await forgetSiteInProfile(tx, agentId, site);
    await tx.insert(audit).values({
      actor,
      action: `Removed ${browserSites[site].label} browser account for agent ${agentId}`,
    });
    return { message: `${browserSites[site].label} account removed.` };
  });
}
