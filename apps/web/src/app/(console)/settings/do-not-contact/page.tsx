import { removeDoNotContactAction } from '@/actions/do-not-contact';
import { AddDoNotContact } from '@/app/add-do-not-contact';
import { Clock, Moment } from '@/app/moment';
import { ConfirmButton } from '@/components/confirm-button';
import { EmptyState } from '@/components/empty-state';
import { ListRow, ListRows } from '@/components/list-row';
import { ListSearch } from '@/components/list-search';
import { PageHeading } from '@/components/page-heading';
import { searchText } from '@/lib/library-display';
import { listDoNotContact } from '@/lib/server/do-not-contact';

export const dynamic = 'force-dynamic';

export default async function DoNotContactPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const query = searchText((await searchParams).q);
  const { entries, total } = await listDoNotContact(query);
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <PageHeading
          title="Do not contact"
          description="No agent writes to anyone here. Who asks an agent to stop is added by itself."
          trail={[{ href: '/settings', label: 'Settings' }]}
          action={<AddDoNotContact />}
        />
        {total > 0 && (
          <ListSearch
            action="/settings/do-not-contact"
            label="Find an address or handle"
            query={query}
          />
        )}
        {entries.length > 0 ? (
          <ListRows label="Do not contact">
            {entries.map((entry) => {
              const optedOut = entry.source === 'opt-out';
              return (
                <li key={entry.recipient}>
                  <ListRow
                    title={
                      <>
                        {entry.label} <span className="muted">{entry.channel}</span>
                      </>
                    }
                    note={entry.evidence}
                    state={
                      <>
                        {optedOut
                          ? `Asked ${entry.agentName ?? 'an agent'} to stop`
                          : `Added by ${entry.actor}`}
                        , <Moment at={entry.createdAt.toISOString()} as="distance" />
                      </>
                    }
                    action={
                      <ConfirmButton
                        aria-label={`Remove ${entry.label}`}
                        title="Let agents contact them again?"
                        description={
                          optedOut
                            ? `${entry.label} asked an agent to stop. Remove them only if they want to hear from you again, or the entry is wrong.`
                            : `Agents will be able to contact ${entry.label} again.`
                        }
                        confirmLabel="Remove"
                        pendingLabel="Removing…"
                        action={removeDoNotContactAction}
                        fields={{ recipient: entry.recipient }}
                      >
                        Remove
                      </ConfirmButton>
                    }
                  />
                </li>
              );
            })}
          </ListRows>
        ) : (
          <EmptyState title={query ? undefined : 'Nobody is on the list'}>
            {query
              ? `Nobody matches “${query}”.`
              : 'Someone who answers “stop” or “unsubscribe” appears here.'}
          </EmptyState>
        )}
        {!query && total > entries.length && (
          <p className="list-more">
            The newest {entries.length} of {total}. Search to find the others.
          </p>
        )}
      </main>
    </Clock>
  );
}
