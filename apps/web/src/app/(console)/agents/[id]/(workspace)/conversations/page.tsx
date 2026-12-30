import type { ReactNode } from 'react';

import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentRefresh } from '@/app/agent-refresh';
import { ConversationList } from '@/app/conversation-list';
import { DmConversation } from '@/app/dm-conversation';
import { EmailConversation } from '@/app/email-conversation';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { ReplyPreferencesRow } from '@/app/reply-preferences-row';
import { XPostConversation } from '@/app/x-post-conversation';
import { XReplyPreferences } from '@/app/x-reply-preferences';
import { EmptyState } from '@/components/empty-state';
import { Group } from '@/components/group';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import { type AgentView, getAgent, getConversationViews } from '@/lib/server/agent-queries';
import { listConversations } from '@/lib/server/conversation-queries';
import { isDoNotContact } from '@/lib/server/do-not-contact';
import { getEmailInbox, getMailbox } from '@/lib/server/email-queries';
import { getXReplyConversation } from '@/lib/server/manual-x-reply-reviews';
import { getDmConversation } from '@/lib/server/x-dm';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { getXReplyPreferences } from '@/lib/server/x-reply-preferences';

interface Search {
  page?: string;
  messagePage?: string;
  emailThread?: string;
  emailMessage?: string;
  dmThread?: string;
  dmIntent?: string;
  reply?: string;
}

const pageNumber = (value: string | undefined) =>
  z.coerce.number().int().min(1).max(100_000).safeParse(value).data ?? 1;
const recordId = (value: string | undefined) => z.uuid().safeParse(value).data;

async function OpenEmail({ view, search }: { view: AgentView; search: Search }) {
  const thread = recordId(search.emailThread);
  const message = recordId(search.emailMessage);
  const inbox = await getEmailInbox(
    view.agent.id,
    thread,
    1,
    pageNumber(search.messagePage),
    message,
  );
  // Without a match the inbox answers with its newest conversation, which nobody asked for.
  const found = inbox.selectedId === thread || inbox.messages.some(({ id }) => id === message);
  const last = inbox.messages.at(-1);
  if (!found || !last) return <Gone agentId={view.agent.id} />;
  return (
    <>
      <EmailConversation inbox={inbox} view={view} stopped={await isDoNotContact([last.sender])} />
      <PendingRunRefresh active={inbox.pending} />
    </>
  );
}

async function OpenDm({ view, search }: { view: AgentView; search: Search }) {
  const thread = await getDmConversation(view.agent.id, {
    thread: recordId(search.dmThread),
    intent: recordId(search.dmIntent),
    page: pageNumber(search.messagePage),
  });
  if (!thread) return <Gone agentId={view.agent.id} />;
  const { contact, name } = thread.peer;
  return (
    <DmConversation thread={thread} view={view} stopped={await isDoNotContact([contact, name])} />
  );
}

async function OpenPost({ view, search }: { view: AgentView; search: Search }) {
  const id = recordId(search.reply);
  const post = id && (await getXReplyConversation(view.agent.id, id));
  if (!post) return <Gone agentId={view.agent.id} />;
  return (
    <XPostConversation
      agent={view.agent}
      post={post}
      stopped={await isDoNotContact([post.contact ?? '', `x:${post.drafts[0].authorId}`])}
    />
  );
}

function Gone({ agentId }: { agentId: string }) {
  return (
    <EmptyState
      title="This conversation is gone"
      action={<Link href={agentLinks.conversations(agentId)}>All conversations</Link>}
    >
      It may have been erased, or belongs to an account that is no longer connected.
    </EmptyState>
  );
}

async function AllConversations({ view, page }: { view: AgentView; page: number }) {
  const { agent } = view;
  const { items, more } = await listConversations(agent.id, page);
  return (
    <>
      {items.length ? (
        <ConversationList agentId={agent.id} agentName={agent.name} items={items} />
      ) : (
        <EmptyState title="No conversations yet">
          Who writes to {agent.name} by email or on X appears here.
        </EmptyState>
      )}
      {(page > 1 || more) && (
        <nav className="feed-pages" aria-label="Pages">
          {page > 1 && (
            <Link href={agentLinks.conversations(agent.id, { page: page - 1 })}>Newer</Link>
          )}
          {more && <Link href={agentLinks.conversations(agent.id, { page: page + 1 })}>Older</Link>}
        </nav>
      )}
      <Channels agentId={agent.id} />
    </>
  );
}

/** Where messages reach the agent, and what it learned from replies posted by hand. */
async function Channels({ agentId }: { agentId: string }) {
  const [{ mailbox }, { connection }, preferences] = await Promise.all([
    getMailbox(agentId),
    getXReplyConnection(agentId),
    getXReplyPreferences(agentId),
  ]);
  return (
    <Group title="Where people write">
      <SettingRow
        label="Email"
        value={mailbox?.enabled ? mailbox.address : 'Off'}
        unset={!mailbox?.enabled}
        href={agentLinks.abilities(agentId, 'email')}
      />
      <SettingRow
        label="X"
        value={connection ? `@${connection.username}` : 'Not connected'}
        unset={!connection}
        href={agentLinks.abilities(agentId, 'x')}
      />
      {preferences && preferences.proposals.length > 0 && (
        <ReplyPreferencesRow count={preferences.proposals.length}>
          <XReplyPreferences agentId={agentId} data={preferences} />
        </ReplyPreferencesRow>
      )}
    </Group>
  );
}

function opened(view: AgentView, search: Search): ReactNode {
  if (search.emailThread || search.emailMessage) return <OpenEmail view={view} search={search} />;
  if (search.dmThread || search.dmIntent) return <OpenDm view={view} search={search} />;
  if (search.reply) return <OpenPost view={view} search={search} />;
  return null;
}

/** Everyone the agent writes with in one list, or the conversation the address names. */
export default async function AgentConversationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const [view, views] = await Promise.all([getAgent(id), getConversationViews(id)]);
  if (!view) notFound();
  const conversation = opened(view, search);
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <div className="conversations-page">
        {conversation ??
          (Object.values(views).some(Boolean) ? (
            <AllConversations view={view} page={pageNumber(search.page)} />
          ) : (
            <EmptyState title="No conversations yet">
              Email and direct messages appear here once {view.agent.name} may use them.
            </EmptyState>
          ))}
        <OpenTarget />
        <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
      </div>
    </Clock>
  );
}
