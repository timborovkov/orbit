'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import {
  addedSiteDomain,
  browserWriteModes,
  isBrowserSite,
  normalizeHandle,
} from '@/lib/browser/sites';
import { parseTotpSecret } from '@/lib/browser/totp';
import { workerBrowserLive } from '@/lib/server/browser-live';
import {
  removeBrowserAccount,
  removeBrowserSite,
  saveBrowserAccount,
  saveBrowserSite,
  setBrowserOpenWeb,
} from '@/lib/server/browser-mutations';

/** x, reddit or an added site's domain, as stored. */
const siteKey = z
  .string()
  .trim()
  .refine(
    (value) => isBrowserSite(value) || ('domain' in addedSiteDomain(value) && !/[/:]/.test(value)),
  );

const accountForm = z.object({
  agentId: z.uuid(),
  site: siteKey,
  username: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .transform((value) => value.replace(/^@/, '')),
  handle: z
    .string()
    .transform(normalizeHandle)
    .pipe(z.string().regex(/^[a-z0-9_-]{1,40}$/)),
  password: z.string().max(512),
  totpSecret: z.string().trim().max(512),
  removeTotp: z.boolean(),
  disclosed: z.boolean(),
});

export async function saveBrowserAccountAction(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = accountForm.safeParse({
    agentId: form.get('agentId'),
    site: form.get('site'),
    username: form.get('username') ?? '',
    handle: form.get('handle') ?? '',
    password: form.get('password') ?? '',
    totpSecret: form.get('totpSecret') ?? '',
    removeTotp: form.get('removeTotp') === 'on',
    disclosed: form.get('disclosed') === 'on',
  });
  if (!parsed.success)
    return {
      error: parsed.error.issues.some((issue) => issue.path[0] === 'handle')
        ? 'Enter the account’s public handle: letters, numbers, _ or -, up to 40.'
        : 'Enter the account username.',
    };
  const totp = parsed.data.totpSecret && parseTotpSecret(parsed.data.totpSecret);
  if (parsed.data.totpSecret && !totp)
    return {
      error: 'Enter the authenticator setup key or otpauth link (SHA-1, 6 digits, 30 seconds).',
    };
  const result = await saveBrowserAccount(actor, {
    ...parsed.data,
    password: parsed.data.password || undefined,
    totpSecret: totp || undefined,
  });
  if (!('error' in result)) revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

export async function removeBrowserAccountAction(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), site: siteKey })
    .safeParse({ agentId: form.get('agentId'), site: form.get('site') });
  if (!parsed.success) return { error: 'Account unavailable.' };
  const result = await removeBrowserAccount(actor, parsed.data.agentId, parsed.data.site);
  if (!('error' in result)) revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

const siteForm = z.object({
  agentId: z.uuid(),
  domain: z.string().trim().min(1).max(2048),
  homeUrl: z.string().trim().max(2048).optional(),
  loginUrl: z.string().trim().max(2048).optional(),
  writeMode: z.enum(browserWriteModes).optional(),
  writesPerHour: z.coerce.number().int().min(1).max(120).optional(),
});

export async function saveBrowserSiteAction(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = siteForm.safeParse({
    agentId: form.get('agentId'),
    domain: form.get('domain') ?? '',
    homeUrl: form.get('homeUrl') ?? undefined,
    loginUrl: form.get('loginUrl') ?? undefined,
    writeMode: form.get('writeMode') ?? undefined,
    writesPerHour: form.get('writesPerHour') ?? undefined,
  });
  if (!parsed.success)
    return {
      error: parsed.error.issues.some((issue) => issue.path[0] === 'writesPerHour')
        ? 'Allow between 1 and 120 changes an hour.'
        : 'Enter the site’s domain and choose what the agent may do there.',
    };
  const result = await saveBrowserSite(actor, {
    ...parsed.data,
    add: form.get('add') === 'on',
  });
  if (!('error' in result)) revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

export async function removeBrowserSiteAction(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), domain: siteKey })
    .safeParse({ agentId: form.get('agentId'), domain: form.get('domain') });
  if (!parsed.success || isBrowserSite(parsed.data.domain)) return { error: 'Site unavailable.' };
  const result = await removeBrowserSite(actor, parsed.data.agentId, parsed.data.domain);
  if (!('error' in result)) revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

export async function setBrowserOpenWebAction(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), enabled: z.enum(['true', 'false']) })
    .safeParse({ agentId: form.get('agentId'), enabled: form.get('enabled') });
  if (!parsed.success) return { error: 'Agent unavailable.' };
  const result = await setBrowserOpenWeb(
    actor,
    parsed.data.agentId,
    parsed.data.enabled === 'true',
  );
  if (!('error' in result)) revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

export type BrowserLiveStatus = {
  session: { purpose: string; site: string } | null;
  frameAt: number | null;
};

/** Live view polling. Undefined when the worker could not answer, so the last status stays. */
export async function fetchBrowserLiveStatus(
  agentId: string,
): Promise<BrowserLiveStatus | null | undefined> {
  await checkOrigin();
  await requireAdmin();
  if (!z.uuid().safeParse(agentId).success) return null;
  try {
    const response = await workerBrowserLive(agentId, 'status');
    if (!response?.ok) return null;
    return (await response.json()) as BrowserLiveStatus;
  } catch {
    return undefined;
  }
}
