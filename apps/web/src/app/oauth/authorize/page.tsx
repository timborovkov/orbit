import type { ReactNode } from 'react';

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { ExternalLink, Globe, PlugZap, TriangleAlert } from 'lucide-react';

import { BrandMark } from '@/app/brand-mark';
import { ConsentForm } from '@/app/oauth/authorize/consent-form';
import { ThemeSwitch } from '@/app/theme';
import { getAdminEmail } from '@/lib/auth';
import { env } from '@/lib/env';
import { validateAuthorizationRequest } from '@/lib/server/oauth/authorize';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Connect to Orbit',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

function ConsentShell({ children }: { children: ReactNode }) {
  return (
    <div className="login-shell">
      <a className="skip-link" href="#consent-main">
        Skip to the request
      </a>
      <aside className="login-visual" aria-label="Orbit workspace">
        <Link className="brand login-brand" href="/" aria-label="Orbit home">
          <BrandMark size={42} />
          <span>Orbit</span>
        </Link>
        <div className="login-intro">
          <p>
            <PlugZap size={13} aria-hidden="true" />
            Connection request
          </p>
        </div>
      </aside>
      <header className="login-header">
        <Link className="brand mobile-login-brand" href="/" aria-label="Orbit home">
          <BrandMark size={34} />
          <span>Orbit</span>
        </Link>
        <ThemeSwitch />
      </header>
      <main id="consent-main" tabIndex={-1} className="login-main">
        <section className="login-card consent-card" aria-labelledby="consent-title">
          {children}
        </section>
      </main>
    </div>
  );
}

/** OAuth authorization endpoint: the administrator's consent screen. */
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams))
    for (const item of [value ?? []].flat()) params.append(key, item);
  const appUrl = env().APP_URL;
  // The session cookie is SameSite=Strict, so the cross-site arrival from the
  // client carries none: sign in, then come back here same-site. Without a
  // session Orbit never fetches a client's metadata document.
  const admin = await getAdminEmail();
  const signIn = `/login?next=${encodeURIComponent(`/oauth/authorize?${params}`)}`;
  const validation = await validateAuthorizationRequest(params, appUrl, {
    allowFetch: Boolean(admin),
  });
  if (validation.kind === 'sign_in') redirect(signIn);
  if (validation.kind === 'redirect') redirect(validation.url);
  if (validation.kind === 'invalid')
    return (
      <ConsentShell>
        <div className="login-heading">
          <span className="login-lock consent-error-icon">
            <TriangleAlert size={20} strokeWidth={1.6} aria-hidden="true" />
          </span>
          <h1 id="consent-title">Can’t connect this client</h1>
          <p className="muted">{validation.message}</p>
        </div>
        <p className="muted">
          Start the connection again from the app you are connecting. Orbit never sends you back to
          an address the client did not register.
        </p>
      </ConsentShell>
    );

  if (!admin) redirect(signIn);

  const { request } = validation;
  return (
    <ConsentShell>
      <div className="login-heading">
        <span className="login-lock">
          <PlugZap size={20} strokeWidth={1.6} aria-hidden="true" />
        </span>
        <h1 id="consent-title">Connect {request.clientName}?</h1>
        <p className="muted">
          It wants to manage this Orbit workspace through MCP, acting under the name you choose.
        </p>
      </div>
      <div className="consent-target">
        {request.publisherHost ? (
          <>
            <span className="muted">Identity published by</span>
            <strong>
              <Globe size={14} aria-hidden="true" />
              {request.publisherHost}
            </strong>
            <span className="muted">Its name and return addresses come from a document there.</span>
          </>
        ) : (
          <span className="muted">The client chose this name itself. Orbit cannot verify it.</span>
        )}
        <span className="muted consent-target-divider">After you decide, Orbit sends you to</span>
        <strong>
          <ExternalLink size={14} aria-hidden="true" />
          {request.redirectHost}
        </strong>
        {request.publisherHost && request.redirectIsLocal && (
          <p className="consent-local-warning">
            <TriangleAlert size={14} aria-hidden="true" />
            <span>
              This is an app on your computer. Orbit can’t verify that it really is{' '}
              {request.clientName}.
            </span>
          </p>
        )}
        <span className="muted">
          Approve only if you started this connection from that app or site.
        </span>
      </div>
      <ConsentForm
        request={params.toString()}
        clientName={request.clientName}
        requestedScope={request.scope}
      />
      <div className="login-note">
        Signed in as {admin}. Revoke connected clients any time in Settings.
      </div>
    </ConsentShell>
  );
}
