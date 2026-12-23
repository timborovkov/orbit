import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { cache } from 'react';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { and, eq, gt, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { currentPrincipal, requirePrincipalScope, type Scope } from '@/lib/principal';
import { derivedKey } from '@/lib/runtime/secrets';
import { audit, sessions } from '@/lib/schema';

/** Shared by the stored session and its cookie, so neither outlives the other. */
const SESSION_SECONDS = 7 * 24 * 60 * 60;
export const SIGN_IN_ACTION = 'Administrator signed in';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function matches(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
/**
 * Ties a session to the password it was opened with, so changing the password ends it. Keyed, so
 * a copy of the database cannot be used to guess the password.
 */
function passwordFingerprint(config: { ORBIT_ADMIN_PASSWORD: string }) {
  const key = process.env.ORBIT_ENCRYPTION_KEY
    ? derivedKey('admin-session')
    : // Without a master key the database URL is the only other server-side secret.
      hash(process.env.DATABASE_URL ?? '');
  return createHmac('sha256', key).update(config.ORBIT_ADMIN_PASSWORD).digest('hex');
}

export async function checkOrigin() {
  const origin = (await headers()).get('origin');
  if (origin !== new URL(env().APP_URL).origin) throw new Error('Invalid request origin');
}

/**
 * Session lookup for a cookie token. Request-memoized so layout, the page, and
 * each workspace loader share one `sessions` query (Sentry N+1 on GET /agents/[id]).
 */
export const getAdminEmailForSession = cache(async function getAdminEmailForSession(
  token: string | undefined,
): Promise<string | null> {
  const config = env();
  if (config.AUTH_DISABLED) {
    const host = (await headers()).get('host');
    if (host !== new URL(config.APP_URL).host) return null;
    return config.AUTH_LOCAL_ADMIN_EMAIL;
  }
  if (!token) return null;
  const found = await db()
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, hash(token)),
        gt(sessions.expiresAt, new Date()),
        eq(sessions.email, config.ORBIT_ADMIN_EMAIL),
        eq(sessions.credentialHash, passwordFingerprint(config)),
      ),
    );
  return found.at(0)?.email ?? null;
});

/**
 * Resolve the acting administrator without redirecting — for Route Handlers and
 * APIs. Inside `runAsPrincipal` this is the external caller, never the cookie.
 */
export async function getAdminEmail(): Promise<string | null> {
  const principal = currentPrincipal();
  if (principal) return principal.actor;
  return getCookieAdminEmail();
}
const getCookieAdminEmail = cache(async function getCookieAdminEmail() {
  return getAdminEmailForSession((await cookies()).get('orbit-session')?.value);
});

export async function requireAdmin() {
  const email = await getAdminEmail();
  if (!email) redirect('/login');
  return email;
}

/**
 * Like `requireAdmin`, and an external caller must also hold `scope`. A browser
 * session is the administrator and holds every scope.
 */
export async function requireScope(scope: Scope) {
  requirePrincipalScope(scope);
  return requireAdmin();
}
async function createSession() {
  const token = randomBytes(32).toString('hex');
  const config = env();
  if (config.AUTH_DISABLED) throw new Error('Sessions are unavailable with AUTH_DISABLED');
  await db().delete(sessions).where(eq(sessions.email, config.ORBIT_ADMIN_EMAIL));
  await db()
    .insert(sessions)
    .values({
      tokenHash: hash(token),
      email: config.ORBIT_ADMIN_EMAIL,
      credentialHash: passwordFingerprint(config),
      expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
    });
  (await cookies()).set('orbit-session', token, {
    httpOnly: true,
    secure: new URL(config.APP_URL).protocol === 'https:',
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_SECONDS,
  });
}

export async function signIn(form: FormData) {
  await checkOrigin();
  const config = env();
  if (config.AUTH_DISABLED) {
    await requireAdmin();
    return 'success' as const;
  }
  // Global account limit is durable across processes; do not trust forwarded IP headers.
  const result = await db().execute(
    sql`
      INSERT INTO login_attempts (identity, attempts, window_start)
      VALUES ('admin', 1, now())
      ON CONFLICT (identity) DO UPDATE SET
        attempts = CASE
          WHEN login_attempts.window_start < now() - interval '15 minutes' THEN 1
          ELSE login_attempts.attempts + 1
        END,
        window_start = CASE
          WHEN login_attempts.window_start < now() - interval '15 minutes' THEN now()
          ELSE login_attempts.window_start
        END
      RETURNING attempts
    `,
  );
  if (Number(result.at(0)?.attempts) > 10) return 'limited' as const;
  const email = form.get('email');
  const password = form.get('password');
  // Compare both, so the response time does not tell which one was wrong.
  const emailMatches = matches(typeof email === 'string' ? email : '', config.ORBIT_ADMIN_EMAIL);
  const passwordMatches = matches(
    typeof password === 'string' ? password : '',
    config.ORBIT_ADMIN_PASSWORD,
  );
  if (!emailMatches || !passwordMatches) return 'invalid' as const;
  await createSession();
  await db().insert(audit).values({
    actor: config.ORBIT_ADMIN_EMAIL,
    action: SIGN_IN_ACTION,
  });
  return 'success' as const;
}
export async function signOut() {
  await checkOrigin();
  const actor = await requireAdmin();
  if (env().AUTH_DISABLED) return '/' as const;
  const token = (await cookies()).get('orbit-session')?.value;
  if (token)
    await db()
      .delete(sessions)
      .where(and(eq(sessions.tokenHash, hash(token)), eq(sessions.email, actor)));
  (await cookies()).delete('orbit-session');
  return '/login' as const;
}
