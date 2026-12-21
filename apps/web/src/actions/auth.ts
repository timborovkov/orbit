'use server';

import { redirect } from 'next/navigation';

import { signIn, signOut } from '@/lib/auth';
import { safeNextPath } from '@/lib/oauth';

export async function login(form: FormData) {
  const result = await signIn(form);
  if (result === 'success') redirect(safeNextPath(form.get('next')) ?? '/');
  const returnPath = safeNextPath(form.get('next'));
  redirect(`/login?error=${result}${returnPath ? `&next=${encodeURIComponent(returnPath)}` : ''}`);
}
export async function logout() {
  redirect(await signOut());
}
