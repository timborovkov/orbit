import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AdminConversation } from '@/app/admin-conversation';
import { Clock } from '@/app/moment';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { getAdminChat } from '@/lib/server/admin-chat';

export default async function AdminChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ run?: string; session?: string; before?: string }>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const search = await searchParams;
  const older = z
    .object({ session: z.uuid(), before: z.coerce.number().int().min(1) })
    .transform(({ session, before }) => ({ sessionId: session, before }))
    .safeParse(search).data;
  const runId = z.uuid().safeParse(search.run).data;
  const chat = await getAdminChat(id, older);
  if (!chat) notFound();
  const base = `/agents/${id}`;
  const now = new Date().toISOString();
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
          Ask about decisions or settings. Replies count towards its spending limits.
        </p>
        <div className="flex flex-wrap gap-4">
          <Link className="person-source-link" href={`${base}?tab=configure`}>
            Edit brief
          </Link>
          <Link className="person-source-link" href={`${base}?tab=log`}>
            Activity
          </Link>
          <Link className="person-source-link" href={`${base}?tab=access`}>
            Settings
          </Link>
        </div>
      </header>
      <Clock now={now}>
        <AdminConversation
          key={`${id}-${older?.sessionId ?? ''}-${older?.before ?? ''}-${runId ?? ''}`}
          agentId={id}
          name={chat.name}
          runId={runId}
          currentVersion={chat.currentVersion}
          past={chat.past}
          open={chat.open}
          writable={!older}
          enabled={enabled}
        />
      </Clock>
      {!older && !enabled && (
        <p className="run-notice">
          This agent is {chat.lifecycle}. Resume it on its Overview to continue chatting.
        </p>
      )}
      {(chat.older || older) && (
        <nav aria-label="Conversation pages" className="flex gap-4">
          {chat.older && (
            <Link
              className="person-source-link"
              href={`${base}/chat?session=${chat.older.sessionId}&before=${chat.older.before}`}
            >
              Older messages
            </Link>
          )}
          {older && (
            <Link className="person-source-link" href={`${base}/chat`}>
              Latest messages
            </Link>
          )}
        </nav>
      )}
    </main>
  );
}
