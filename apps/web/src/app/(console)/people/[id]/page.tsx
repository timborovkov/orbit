import type { ReactNode } from 'react';

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { z } from 'zod';

import { deletePersonContact } from '@/actions/people';
import { Clock, Moment } from '@/app/moment';
import { PersonAccountMenu } from '@/app/person-account-menu';
import { AddContact, type LinkedAccount, LinkPerson } from '@/app/person-panels';
import { StopContact } from '@/app/stop-contact';
import { ConfirmButton } from '@/components/confirm-button';
import { ExternalLink } from '@/components/external-link';
import { Group } from '@/components/group';
import { ListPages } from '@/components/list-pages';
import { ListRow } from '@/components/list-row';
import { PageHeading } from '@/components/page-heading';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import { channelAdapter, channelItemHref, channelLabel } from '@/lib/runtime/channels/registry';
import { getPerson, personHref } from '@/lib/server/people-queries';

export const dynamic = 'force-dynamic';

type PersonView = Exclude<NonNullable<Awaited<ReturnType<typeof getPerson>>>, { movedTo: string }>;
type Identity = PersonView['identities'][number];

interface Source {
  agentId: string | null;
  threadId: string | null;
  runId: string | null;
  postId: string | null;
  channel?: string;
  sourceId?: string | null;
}

/** Where in Orbit, and where on the site itself, a record can be read. */
function sourceLinks(source: Source) {
  const { agentId, threadId, runId, sourceId } = source;
  const inside =
    agentId && threadId
      ? agentLinks.email(agentId, { thread: threadId, message: sourceId ?? undefined })
      : agentId && runId
        ? agentLinks.run(agentId, runId)
        : null;
  return { inside, outside: channelItemHref(source.channel ?? null, source.postId) };
}

/** A record as a link, with the original on the site itself where there is one. */
function SourceLink({ source, children }: { source: Source; children: ReactNode }) {
  const { inside, outside } = sourceLinks(source);
  if (!inside && !outside) return <span>{children}</span>;
  return (
    <>
      {inside && <Link href={inside}>{children}</Link>}
      {inside && outside && ', '}
      {outside && (
        <ExternalLink href={outside}>
          {inside ? `original on ${channelLabel(source.channel ?? '')}` : children}
        </ExternalLink>
      )}
    </>
  );
}

const identityLabel = (identity: Identity) =>
  identity.handle ? `@${identity.handle}` : identity.identityKey;

const linkedAccount = (identity: Identity): LinkedAccount => ({
  id: identity.id,
  label: identityLabel(identity),
  sourceId: identity.sourceId,
  revision: identity.revision,
});

function identityNote(identity: Identity) {
  if (identity.emailConfirmed) return 'You confirmed this address';
  if (identity.linkState === 'inferred') return 'Probably theirs, please check';
  if (identity.linkState === 'confirmed') return 'You linked it';
  return null;
}

function identityLinks(identity: Identity) {
  const { inside, outside } = sourceLinks(identity);
  const claim =
    identity.claimEvidence && sourceLinks({ ...identity.claimEvidence, channel: identity.channel });
  const claimed = claim && (claim.inside ?? claim.outside);
  return [
    ...(inside ? [{ label: 'Where it was seen', href: inside }] : []),
    ...(outside
      ? [{ label: `Open on ${channelLabel(identity.channel)}`, href: outside, external: true }]
      : []),
    ...(claimed && claimed !== inside && claimed !== outside
      ? [
          {
            label: `Where they named ${identity.channel === 'email' ? '@' : ''}${identity.claimEvidence?.claim}`,
            href: claimed,
            external: !claim.inside,
          },
        ]
      : []),
  ];
}

function Reach({ person }: { person: PersonView }) {
  return (
    <Group
      id="person-identities"
      title="How to reach them"
      action={<AddContact personId={person.id} named={Boolean(person.internalName)} />}
    >
      {person.identities.map((identity) => {
        const match = person.identities.find(({ id }) => id === identity.linkedViaId);
        const note = identityNote(identity);
        return (
          <SettingRow
            key={identity.id}
            label={channelLabel(identity.channel)}
            value={
              <>
                {identityLabel(identity)}
                {note && <span className="person-note">{note}</span>}
              </>
            }
            control={
              <PersonAccountMenu
                account={{
                  ...linkedAccount(identity),
                  personId: person.id,
                  links: identityLinks(identity),
                  match:
                    identity.linkState === 'inferred' && match ? linkedAccount(match) : undefined,
                  linked: identity.linkState !== 'standalone',
                  emailConfirmed: identity.emailConfirmed,
                }}
              />
            }
          />
        );
      })}
      {person.contacts.map((contact) => (
        <SettingRow
          key={contact.id}
          label={contact.kind === 'phone' ? 'Phone' : 'Instagram'}
          value={
            <>
              {contact.label}
              {contact.providerAccountId && (
                <span className="person-note">Account ID {contact.providerAccountId}</span>
              )}
            </>
          }
          control={
            <ConfirmButton
              aria-label={`Remove ${contact.label}`}
              title={`Remove ${contact.label}?`}
              description="You can add it again later."
              confirmLabel="Remove"
              pendingLabel="Removing…"
              action={deletePersonContact}
              fields={{ personId: person.id, contactId: contact.id }}
            >
              Remove
            </ConfirmButton>
          }
        />
      ))}
      {!person.identities.length && !person.contacts.length && (
        <p className="group-empty">Nothing yet.</p>
      )}
    </Group>
  );
}

/** What each agent wrote down about them. One agent does not see what another knows. */
function Known({ person }: { person: PersonView }) {
  return (
    <Group title="What agents know">
      {person.known.map(({ agent, memories, notes }) => (
        <section key={agent.id} className="person-known" aria-label={`What ${agent.name} knows`}>
          <h3>{agent.name}</h3>
          <ul role="list">
            {memories.map((memory) => (
              <li key={memory.id}>
                <p>
                  <span className="muted">{memory.topic}</span> {memory.value}
                </p>
                <Link href={agentLinks.memoryEvidence(agent.id, memory)}>Where from</Link>
              </li>
            ))}
            {notes.map((note) => (
              <li key={note.id}>
                <p>{note.summary}</p>
                <blockquote>{note.excerpt}</blockquote>
                <p className="person-sources">
                  <SourceLink source={{ ...note, agentId: agent.id }}>Where from</SourceLink>
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!person.known.length && <p className="group-empty">Nothing noted yet.</p>}
    </Group>
  );
}

function interactionLabel(channel: string, sent: boolean) {
  const activity = channelAdapter(channel)?.activity;
  const label = channelLabel(channel);
  return sent ? (activity?.sentLabel ?? `Sent on ${label}`) : (activity?.receivedLabel ?? label);
}

function Conversations({ person, page }: { person: PersonView; page: number }) {
  return (
    <>
      <Group title="Conversations">
        {person.interactions.length > 0 ? (
          <ol className="person-conversations" role="list">
            {person.interactions.map((entry) => {
              const outside = channelItemHref(entry.channel, entry.sources[0]?.providerId ?? null);
              return (
                <li key={`${entry.channel}:${entry.sent}:${entry.eventKey}`}>
                  <p className="person-entry-head">
                    <span>{interactionLabel(entry.channel, entry.sent)}</span>
                    <Moment at={new Date(entry.occurredAt).toISOString()} />
                  </p>
                  <p className="preserve-text">{entry.title}</p>
                  <p className="person-sources">
                    {entry.sources.map((source, index) => (
                      <span key={`${source.agentId}:${source.sourceId}`}>
                        {index > 0 && ', '}
                        <SourceLink source={{ ...source, postId: null }}>
                          {entry.sent ? 'By' : 'With'} {source.agentName}
                        </SourceLink>
                      </span>
                    ))}
                    {outside && (
                      <ExternalLink href={outside}>
                        View original on {channelLabel(entry.channel)}
                      </ExternalLink>
                    )}
                  </p>
                </li>
              );
            })}
          </ol>
        ) : (
          <p className="group-empty">No conversations yet.</p>
        )}
      </Group>
      <ListPages
        label="Conversation pages"
        page={page}
        more={person.hasOlder}
        href={(number) => {
          const query = new URLSearchParams();
          if (person.selectedAgent) query.set('agent', person.selectedAgent.id);
          if (number > 1) query.set('page', String(number));
          return personHref(person.id) + (query.size ? `?${query.toString()}` : '');
        }}
      />
    </>
  );
}

const changeLabels = {
  infer: 'Orbit matched two accounts',
  confirm: 'Confirmed as the same person',
  unlink: 'Separated an account',
  rollback: 'Orbit took a match back',
};

function LinkHistory({ person }: { person: PersonView }) {
  if (!person.changes.length) return null;
  return (
    <details className="person-history">
      <summary>How the accounts came together</summary>
      <ul className="group-surface person-conversations" role="list">
        {person.changes.map((change) => (
          <li key={change.id}>
            <p className="person-entry-head">
              <span>{changeLabels[change.action]}</span>
              <Moment at={change.createdAt.toISOString()} />
            </p>
            <p>{change.reason}</p>
            <p className="person-sources">
              {change.actor}
              {change.evidence.map(({ channel, sourceId }) => {
                const source = person.evidence.find(
                  (record) => record.id === sourceId && record.channel === channel,
                );
                return (
                  <span key={`${channel}:${sourceId}`}>
                    {source ? (
                      <SourceLink source={{ ...source, sourceId }}>
                        {channelLabel(channel)} evidence
                      </SourceLink>
                    ) : (
                      'a record that is gone'
                    )}
                  </span>
                );
              })}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The other account being linked, waiting for a yes. */
function Linking({ person, source }: { person: PersonView; source: Identity }) {
  const targets = person.identities.filter(({ sourceId }) => sourceId).map(linkedAccount);
  return (
    <div className="people-linking">
      <p>
        Is {identityLabel(source)} the same person?{' '}
        <SourceLink source={source}>Where it was seen</SourceLink>
        {!targets.length && ' No record shows this person yet, so nothing can be linked.'}
      </p>
      <Link href={personHref(person.id)}>Cancel</Link>
      {targets.length > 0 && source.sourceId && (
        <LinkPerson account={linkedAccount(source)} targets={targets} name={person.name} />
      )}
    </div>
  );
}

/** Shows one agent's view of them, where several know them. */
function AgentFilter({ person }: { person: PersonView }) {
  if (person.agents.length < 2) return null;
  return (
    <nav className="segment person-filter" aria-label="Agents">
      {[{ id: undefined, name: 'All agents' }, ...person.agents].map(({ id, name }) => (
        <Link
          key={id ?? 'all'}
          href={personHref(person.id) + (id ? `?agent=${id}` : '')}
          aria-current={person.selectedAgent?.id === id ? 'page' : undefined}
        >
          {name}
        </Link>
      ))}
    </nav>
  );
}

/** The account that stands for them on the do-not-contact list, which covers all the others. */
function contactOf(person: PersonView) {
  const identity = person.identities[0];
  if (!identity) return null;
  if (identity.channel === 'email') return identity.identityKey;
  return identity.handle ? `@${identity.handle}` : `x:${identity.identityKey}`;
}

export default async function PersonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ agent?: string; page?: string; link?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(id).success) notFound();
  const agent = z.uuid().safeParse(search.agent).data;
  const link = z.uuid().safeParse(search.link).data;
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const person = await getPerson(id, page, agent, link);
  if (!person) notFound();
  if (!('name' in person)) redirect(personHref(person.movedTo));
  const contact = contactOf(person);

  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main people-workspace person-record" id="main" tabIndex={-1}>
        <PageHeading
          title={person.name}
          trail={[{ href: '/people', label: 'People' }]}
          description={
            person.stopped ? (
              <Link href="/settings/do-not-contact">Nobody contacts them any more</Link>
            ) : undefined
          }
          action={
            !person.stopped && contact && <StopContact contact={contact} name={person.name} />
          }
        />
        {person.linkSource && <Linking person={person} source={person.linkSource} />}
        <Reach person={person} />
        <AgentFilter person={person} />
        <Known person={person} />
        <Conversations person={person} page={page} />
        {person.introductions.length > 0 && (
          <Group title="Introductions">
            {person.introductions.map((introduction) => (
              <ListRow
                key={introduction.id}
                href={`/people/introductions/${introduction.id}`}
                title={`With ${introduction.other}`}
                note={`Suggested by ${introduction.agentName}`}
                state={introduction.dismissedAt ? 'Dismissed' : undefined}
              />
            ))}
          </Group>
        )}
        <LinkHistory person={person} />
      </main>
    </Clock>
  );
}
