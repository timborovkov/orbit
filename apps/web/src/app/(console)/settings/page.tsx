import { ApiTokensSettings } from '@/components/api-tokens-settings';
import { DoNotContactSettings } from '@/components/do-not-contact-settings';
import { OAuthGrantsSettings } from '@/components/oauth-grants-settings';
import { listApiTokens } from '@/lib/server/api-tokens';
import { listDoNotContact } from '@/lib/server/do-not-contact';
import { listOAuthGrants } from '@/lib/server/oauth/grants';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ contact?: string | string[] }>;
}) {
  const { contact } = await searchParams;
  const search = typeof contact === 'string' ? contact.slice(0, 200) : '';
  const [tokens, grants, blocked] = await Promise.all([
    listApiTokens(),
    listOAuthGrants(),
    listDoNotContact(search),
  ]);
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="page-heading">
        <div>
          <h1>Settings</h1>
          <p className="muted">
            Who agents must leave alone, and access for tools outside the browser.
          </p>
        </div>
      </div>
      <DoNotContactSettings
        search={search}
        total={blocked.total}
        items={blocked.entries.map((entry) => ({
          recipient: entry.recipient,
          label: entry.label,
          channel: entry.channel,
          source: entry.source,
          evidence: entry.evidence,
          addedBy: entry.agentName ?? entry.actor,
          createdAt: entry.createdAt.toISOString(),
        }))}
      />
      <ApiTokensSettings
        items={tokens.map((token) => ({
          id: token.id,
          name: token.name,
          scope: token.scope,
          displayPrefix: token.displayPrefix,
          createdAt: token.createdAt.toISOString(),
          expiresAt: token.expiresAt.toISOString(),
          lastUsedAt: token.lastUsedAt?.toISOString() ?? null,
          status: token.status,
        }))}
      />
      <OAuthGrantsSettings
        items={grants.map((grant) => ({
          id: grant.id,
          name: grant.name,
          clientName: grant.clientName,
          redirectHost: grant.redirectHost,
          scope: grant.scope,
          createdAt: grant.createdAt.toISOString(),
          lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
          status: grant.status,
        }))}
      />
    </main>
  );
}
