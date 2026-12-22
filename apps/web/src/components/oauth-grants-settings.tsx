'use client';

import { useId, useState } from 'react';

import { PlugZap } from 'lucide-react';

import { revokeOAuthGrantAction } from '@/actions/oauth';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { LibraryTable } from '@/components/library-table';
import { Button } from '@/components/ui/button';
import { formatShortTimestamp } from '@/lib/format';
import type { Scope } from '@/lib/principal';

export interface OAuthGrantListItem {
  id: string;
  name: string;
  clientName: string;
  redirectHost: string;
  scope: Scope;
  createdAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

const scopeLabels: Record<Scope, string> = {
  read: 'Read',
  operate: 'Operate',
  admin: 'Admin',
};
const statusLabels: Record<OAuthGrantListItem['status'], string> = {
  active: 'Active',
  expired: 'Expired',
  revoked: 'Revoked',
};

function GrantDates({ grant }: { grant: OAuthGrantListItem }) {
  return (
    <>
      Connected {formatShortTimestamp(grant.createdAt)} · Last used{' '}
      {grant.lastUsedAt ? formatShortTimestamp(grant.lastUsedAt) : 'never'}
    </>
  );
}

export function OAuthGrantsSettings({ items }: { items: OAuthGrantListItem[] }) {
  const [revoking, setRevoking] = useState<OAuthGrantListItem | null>(null);
  const headingId = useId();

  function revokeButton(grant: OAuthGrantListItem) {
    if (grant.status === 'revoked') return null;
    return (
      <Button
        type="button"
        variant="destructive"
        size="sm"
        aria-label={`Revoke ${grant.name}`}
        onClick={() => setRevoking(grant)}
      >
        Revoke
      </Button>
    );
  }

  return (
    <section aria-labelledby={headingId} className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h2 id={headingId}>Connected clients</h2>
          <p className="muted">
            Hosted assistants such as ChatGPT or Claude connect through Orbit’s sign-in and your
            approval. Each request acts as the connection’s name in the audit log.
          </p>
        </div>
      </div>

      {!items.length ? (
        <EmptyState icon={<PlugZap />} title="No connected clients">
          Add Orbit’s MCP endpoint to an assistant. It sends you here to approve the connection.
        </EmptyState>
      ) : (
        <>
          <LibraryTable columns={['Connection', 'Scope', 'Status']}>
            {items.map((grant) => (
              <tr key={grant.id}>
                <td>
                  <span className="library-primary">{grant.name}</span>
                  <div className="library-secondary">
                    {grant.clientName} · <code>{grant.redirectHost}</code> ·{' '}
                    <GrantDates grant={grant} />
                  </div>
                </td>
                <td>
                  <span className="library-meta">{scopeLabels[grant.scope]}</span>
                </td>
                <td>
                  <span className="state-label">{statusLabels[grant.status]}</span>
                </td>
                <td>{revokeButton(grant)}</td>
              </tr>
            ))}
          </LibraryTable>

          <ul className="library-card-list">
            {items.map((grant) => (
              <li key={grant.id} className="library-card">
                <div className="library-card-copy">
                  <span className="library-primary">{grant.name}</span>
                  <div className="library-secondary">
                    {grant.clientName} · <code>{grant.redirectHost}</code>
                  </div>
                  <div className="library-secondary">
                    {scopeLabels[grant.scope]} · {statusLabels[grant.status]}
                  </div>
                  <div className="library-meta">
                    <GrantDates grant={grant} />
                  </div>
                </div>
                {revokeButton(grant)}
              </li>
            ))}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={Boolean(revoking)}
        title="Revoke connection?"
        description={
          <>
            Revoke “{revoking?.name}”? {revoking?.clientName} loses access immediately and must ask
            for approval again. This cannot be undone.
          </>
        }
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        onConfirm={async () => {
          if (!revoking) return;
          const data = new FormData();
          data.set('grantId', revoking.id);
          await revokeOAuthGrantAction(data);
        }}
        onClose={() => setRevoking(null)}
      />
    </section>
  );
}
