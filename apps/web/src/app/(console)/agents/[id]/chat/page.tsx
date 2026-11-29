import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AdminChatComposer } from '@/app/admin-chat-composer';
import { ChatConfigCard } from '@/app/chat-config-card';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import { Message, MessageContent } from '@/components/ai-elements/message';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { getAdminChat } from '@/lib/server/admin-chat';

export default async function AdminChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ run?: string; page?: string }>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const search = await searchParams;
  const page = z.coerce.number().int().min(1).max(100000).safeParse(search.page).data ?? 1;
  const runId = z.uuid().safeParse(search.run).data;
  const chat = await getAdminChat(id, page);
  if (!chat) notFound();
  const latest = chat.turns.at(-1);
  const pending = latest?.status === 'queued' || latest?.status === 'running';
  const base = `/agents/${id}`;
  const enabled = canEnqueueSimulation(chat.lifecycle);
  return (
    <main className="workspace-main admin-chat-main space-y-5" id="main" tabIndex={-1}>
      <nav className="agent-breadcrumb" aria-label="Breadcrumb">
        <ol>
          <li>
            <Link href="/agents">Agents</Link>
          </li>
          <li>
            <Link href={base}>{chat.name}</Link>
          </li>
          <li aria-current="page">Admin chat</li>
        </ol>
      </nav>
      <header className="space-y-2">
        <h1>Chat with {chat.name}</h1>
        <p className="muted">
          Ask about a decision or discuss a change to this agent’s settings. Replies use the agent’s
          model budget.
        </p>
        <div className="flex flex-wrap gap-4">
          <Link className="person-source-link" href={`${base}?tab=configure`}>
            Edit configuration
          </Link>
          <Link className="person-source-link" href={`${base}?tab=history`}>
            Run history
          </Link>
          <Link className="person-source-link" href={`${base}?tab=access`}>
            Access settings
          </Link>
        </div>
      </header>
      <div className="playground-chat-shell">
        <Conversation
          className="playground-conversation"
          aria-label="Private conversation"
          data-empty={!chat.turns.length || undefined}
        >
          <ConversationContent scrollClassName="max-h-[inherit] overflow-y-auto">
            {chat.turns.length === 0 && (
              <ConversationEmptyState
                title="No messages yet"
                description="Start here, or open a run in History to ask about a specific decision."
              />
            )}
            {chat.turns.map((turn) => (
              <ChatTurn
                key={turn.id}
                agentId={id}
                name={chat.name}
                currentVersion={chat.currentVersion}
                turn={turn}
              />
            ))}
          </ConversationContent>
          <ConversationScrollButton aria-label="Scroll to latest message" />
        </Conversation>
      </div>
      <ConversationPages base={base} page={page} hasOlder={chat.hasOlder} />
      {page === 1 && (
        <>
          {!enabled && (
            <p className="run-notice">
              This agent is {chat.lifecycle}. Resume it in Access to continue chatting.
            </p>
          )}
          <AdminChatComposer
            key={`${id}-${runId ?? ''}`}
            agentId={id}
            runId={runId}
            lastTurn={latest?.id ?? null}
            disabled={pending || !enabled}
          />
          <PendingRunRefresh active={pending} />
        </>
      )}
    </main>
  );
}

function ChatTurn({
  agentId,
  name,
  currentVersion,
  turn,
}: {
  agentId: string;
  name: string;
  currentVersion: number;
  turn: NonNullable<Awaited<ReturnType<typeof getAdminChat>>>['turns'][number];
}) {
  return (
    <>
      <Message from="user">
        <MessageContent>
          <strong>You</strong>
          <p className="whitespace-pre-wrap wrap-anywhere">{turn.question}</p>
        </MessageContent>
      </Message>
      <Message from="assistant">
        <MessageContent>
          <strong>
            {name} · v{turn.version}
          </strong>
          <p className="whitespace-pre-wrap wrap-anywhere">
            {turn.status === 'completed'
              ? turn.answer
              : (turn.error ??
                (turn.status === 'queued'
                  ? 'Waiting for the worker…'
                  : turn.status === 'running'
                    ? 'Preparing a reply…'
                    : 'The reply was interrupted.'))}
          </p>
          {turn.changes && (
            <ChatConfigCard
              agentId={agentId}
              turnId={turn.id}
              version={turn.version}
              currentVersion={currentVersion}
              changes={turn.changes}
              review={turn.review}
            />
          )}
        </MessageContent>
      </Message>
    </>
  );
}

function ConversationPages({
  base,
  page,
  hasOlder,
}: {
  base: string;
  page: number;
  hasOlder: boolean;
}) {
  if (!hasOlder && page === 1) return null;
  return (
    <nav aria-label="Conversation pages" className="flex gap-4">
      {hasOlder && (
        <Link className="person-source-link" href={`${base}/chat?page=${page + 1}`}>
          Older messages
        </Link>
      )}
      {page > 1 && (
        <Link className="person-source-link" href={`${base}/chat?page=${page - 1}`}>
          Newer messages
        </Link>
      )}
    </nav>
  );
}
