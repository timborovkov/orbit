import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ArrowRight, LockKeyhole } from 'lucide-react';

import { login } from '@/actions/auth';
import { BrandMark } from '@/app/brand-mark';
import { PasswordField } from '@/app/login/password-field';
import { ThemeSwitch } from '@/app/theme';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SubmitButton } from '@/components/ui/submit-button';
import { env } from '@/lib/env';
import { safeNextPath } from '@/lib/oauth';

export const dynamic = 'force-dynamic';
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next: requestedNext } = await searchParams;
  // Only a same-origin path, such as an OAuth consent screen waiting for sign-in.
  if (env().AUTH_DISABLED) redirect(safeNextPath(requestedNext) ?? '/');
  const returnPath = safeNextPath(requestedNext);
  const invalid = Boolean(error);
  return (
    <div className="login-shell">
      <a className="skip-link" href="#login-main">
        Skip to sign in
      </a>
      <aside className="login-visual" aria-label="Orbit workspace">
        <Link className="brand login-brand" href="/login" aria-label="Orbit home">
          <BrandMark size={42} />
          <span>Orbit</span>
        </Link>
        <div className="login-intro">
          <p>
            <LockKeyhole size={13} aria-hidden="true" />
            Private workspace
          </p>
        </div>
      </aside>
      <header className="login-header">
        <Link className="brand mobile-login-brand" href="/login" aria-label="Orbit home">
          <BrandMark size={34} />
          <span>Orbit</span>
        </Link>
        <ThemeSwitch />
      </header>
      <main id="login-main" tabIndex={-1} className="login-main">
        <section className="login-card" aria-labelledby="login-title">
          <div className="login-heading">
            <span className="login-lock">
              <LockKeyhole size={20} strokeWidth={1.6} aria-hidden="true" />
            </span>
            <h1 id="login-title">Sign in to Orbit</h1>
          </div>
          <form action={login}>
            {returnPath && <input type="hidden" name="next" value={returnPath} />}
            <FieldGroup className="gap-5">
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor="email">Email address</FieldLabel>
                <Input
                  id="email"
                  name="email"
                  aria-describedby={error ? 'login-error' : undefined}
                  aria-invalid={invalid || undefined}
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  className="m-0 min-h-11"
                />
              </Field>
              <PasswordField error={invalid} />
              {error && (
                <FieldError id="login-error" className="form-error m-0">
                  {error === 'limited'
                    ? 'Too many attempts. Try again in 15 minutes.'
                    : 'Unable to sign in. Check your credentials.'}
                </FieldError>
              )}
              <SubmitButton className="login-submit" pendingLabel="Signing in…">
                Sign in <ArrowRight size={16} aria-hidden="true" />
              </SubmitButton>
            </FieldGroup>
          </form>
          <div className="login-note">
            <LockKeyhole size={12} />
            Administrator access only
          </div>
        </section>
      </main>
    </div>
  );
}
