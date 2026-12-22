import { revokeApiTokenAction } from '@/actions/api-tokens';
import { revokeOAuthGrantAction } from '@/actions/oauth';
import { CreateToken } from '@/app/create-token';
import { Clock, Moment } from '@/app/moment';
import { ConfirmButton } from '@/components/confirm-button';
import { Group } from '@/components/group';
import { ListRow } from '@/components/list-row';
import { PageHeading } from '@/components/page-heading';
import { scopeLabels } from '@/lib/api-tokens';
import { listApiTokens } from '@/lib/server/api-tokens';
import { listOAuthGrants } from '@/lib/server/oauth/grants';

export const dynamic = 'force-dynamic';

function LastUsed({ at }: { at: Date | null }) {
  if (!at) return 'never used';
  return (
    <>
      last used <Moment at={at.toISOString()} as="distance" />
    </>
  );
}

const ended = { expired: 'Expired', revoked: 'Revoked' };

export default async function AccessPage() {
  const [tokens, grants] = await Promise.all([listApiTokens(), listOAuthGrants()]);
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <PageHeading
          title="API access and apps"
          trail={[{ href: '/settings', label: 'Settings' }]}
        />
        <Group
          title="API tokens"
          description="For your own scripts and tools."
          action={<CreateToken />}
        >
          {tokens.map((token) => (
            <ListRow
              key={token.id}
              title={token.name}
              note={
                <>
                  {scopeLabels[token.scope]}, <LastUsed at={token.lastUsedAt} />,{' '}
                  <code>{token.displayPrefix}…</code>
                </>
              }
              state={
                token.status === 'active' ? (
                  <>
                    Ends <Moment at={token.expiresAt.toISOString()} as="distance" />
                  </>
                ) : (
                  ended[token.status]
                )
              }
              action={
                token.status === 'active' ? (
                  <ConfirmButton
                    aria-label={`Revoke ${token.name}`}
                    title="Revoke token?"
                    description={`What uses “${token.name}” loses access at once. This cannot be undone.`}
                    confirmLabel="Revoke"
                    pendingLabel="Revoking…"
                    action={revokeApiTokenAction}
                    fields={{ tokenId: token.id }}
                  >
                    Revoke
                  </ConfirmButton>
                ) : null
              }
            />
          ))}
          {!tokens.length && <p className="group-empty">No tokens yet.</p>}
        </Group>
        <Group
          title="Connected apps"
          description="Assistants such as Claude or ChatGPT that you let in."
        >
          {grants.map((grant) => (
            <ListRow
              key={grant.id}
              title={grant.name}
              note={
                <>
                  {grant.clientName} at {grant.redirectHost}, {scopeLabels[grant.scope]},{' '}
                  <LastUsed at={grant.lastUsedAt} />
                </>
              }
              state={
                grant.status === 'active' ? (
                  <>
                    Connected <Moment at={grant.createdAt.toISOString()} as="distance" />
                  </>
                ) : (
                  ended[grant.status]
                )
              }
              action={
                grant.status === 'revoked' ? null : (
                  <ConfirmButton
                    aria-label={`Revoke ${grant.name}`}
                    title="Revoke connection?"
                    description={`${grant.clientName} loses access at once and must ask you again. This cannot be undone.`}
                    confirmLabel="Revoke"
                    pendingLabel="Revoking…"
                    action={revokeOAuthGrantAction}
                    fields={{ grantId: grant.id }}
                  >
                    Revoke
                  </ConfirmButton>
                )
              }
            />
          ))}
          {!grants.length && (
            <p className="group-empty">
              Add Orbit in an assistant as an MCP server. It then sends you here to let it in.
            </p>
          )}
        </Group>
      </main>
    </Clock>
  );
}
