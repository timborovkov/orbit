'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { env } from '@/lib/env';
import {
  approveAuthorization,
  consentFormInput,
  denyAuthorization,
  validateAuthorizationRequest,
} from '@/lib/server/oauth/authorize';
import { revokeOAuthGrant } from '@/lib/server/oauth/grants';

/**
 * Re-validates the authorization request the consent form carries. Callers
 * have already required the administrator, so a stale metadata document may
 * be fetched again.
 */
async function authorizationRequest(form: FormData) {
  const appUrl = env().APP_URL;
  const request = form.get('request');
  const validation = await validateAuthorizationRequest(
    new URLSearchParams(typeof request === 'string' ? request : ''),
    appUrl,
    { allowFetch: true },
  );
  if (validation.kind === 'redirect') redirect(validation.url);
  if (validation.kind === 'invalid') throw new Error(validation.message);
  if (validation.kind === 'sign_in') throw new Error('Sign in again to continue.');
  return { appUrl, request: validation.request };
}

export async function approveOAuthAction(
  _state: { error?: string },
  form: FormData,
): Promise<{ error?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const { appUrl, request } = await authorizationRequest(form);
  const consent = consentFormInput.safeParse({
    name: form.get('name'),
    scope: form.get('scope'),
    confirmAdmin: form.get('confirmAdmin'),
  });
  if (!consent.success)
    return { error: consent.error.issues[0]?.message ?? 'Check the name and access level.' };
  const target = await approveAuthorization(actor, request, consent.data, appUrl);
  revalidatePath('/settings', 'layout');
  redirect(target);
}

export async function denyOAuthAction(form: FormData): Promise<void> {
  await checkOrigin();
  await requireAdmin();
  const { appUrl, request } = await authorizationRequest(form);
  redirect(denyAuthorization(request, appUrl));
}

export async function revokeOAuthGrantAction(form: FormData): Promise<void> {
  await checkOrigin();
  const actor = await requireAdmin();
  await revokeOAuthGrant(actor, z.uuid().parse(form.get('grantId')));
  revalidatePath('/settings', 'layout');
}
