'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { browserSiteIds, normalizeHandle } from '@/lib/browser/sites';
import { parseTotpSecret } from '@/lib/browser/totp';
import { workerBrowserLive } from '@/lib/server/browser-live';
import { removeBrowserAccount, saveBrowserAccount } from '@/lib/server/browser-mutations';

const accountForm = z.object({
  agentId: z.uuid(),
  site: z.enum(browserSiteIds),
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
    .object({ agentId: z.uuid(), site: z.enum(browserSiteIds) })
    .safeParse({ agentId: form.get('agentId'), site: form.get('site') });
  if (!parsed.success) return { error: 'Account unavailable.' };
  const result = await removeBrowserAccount(actor, parsed.data.agentId, parsed.data.site);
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
