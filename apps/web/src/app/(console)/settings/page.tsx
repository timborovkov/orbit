import { ApiTokensSettings } from '@/components/api-tokens-settings';
import { listApiTokens } from '@/lib/server/api-tokens';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const tokens = await listApiTokens();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="page-heading">
        <div>
          <h1>Settings</h1>
          <p className="muted">Workspace-wide access for tools outside the browser.</p>
        </div>
      </div>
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
    </main>
  );
}
