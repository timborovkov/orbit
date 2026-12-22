import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AdminConversation } from '@/app/admin-conversation';
import { Clock } from '@/app/moment';
import { PageHeading } from '@/components/page-heading';
import { agentLinks } from '@/lib/agent-links';
import { briefTexts } from '@/lib/brief-texts';
import { canStartSession } from '@/lib/lifecycle';
import { getAdminChat } from '@/lib/server/admin-chat';

export default async function AdminChatPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ run?: string; session?: string; before?: string; rewrite?: string }>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const search = await searchParams;
  const older = z
    .object({ session: z.uuid(), before: z.coerce.number().int().min(1) })
    .transform(({ session, before }) => ({ sessionId: session, before }))
    .safeParse(search).data;
  const runId = z.uuid().safeParse(search.run).data;
  const rewrite = briefTexts.find(({ name }) => name === search.rewrite);
  const chat = await getAdminChat(id, older);
  if (!chat) notFound();
  const now = new Date().toISOString();
  const enabled = canStartSession(chat.lifecycle);
  return (
    <main className="workspace-main admin-chat-main space-y-5" id="main" tabIndex={-1}>
      <PageHeading
        title={`Chat with ${chat.name}`}
        description="Ask about decisions or settings. Replies count towards its spending limits."
        trail={[{ href: agentLinks.today(id), label: chat.name }]}
      />
      <Clock now={now}>
        <AdminConversation
          key={`${id}-${older?.sessionId ?? ''}-${older?.before ?? ''}-${runId ?? ''}-${rewrite?.name ?? ''}`}
          agentId={id}
          name={chat.name}
          runId={runId}
          firstDraft={rewrite && `Suggest a better text for “${rewrite.label}” in your brief. `}
          currentVersion={chat.currentVersion}
          past={chat.past}
          open={chat.open}
          writable={!older}
          enabled={enabled}
        />
      </Clock>
      {!older && !enabled && (
        <p className="run-notice">
          This agent is {chat.lifecycle}. Resume it from its status to continue chatting.
        </p>
      )}
      {(chat.older || older) && (
        <nav aria-label="Conversation pages" className="flex gap-4">
          {chat.older && (
            <Link
              className="person-source-link"
              href={agentLinks.chat(id, {
                session: chat.older.sessionId,
                before: chat.older.before,
              })}
            >
              Older messages
            </Link>
          )}
          {older && (
            <Link className="person-source-link" href={agentLinks.chat(id)}>
              Latest messages
            </Link>
          )}
        </nav>
      )}
    </main>
  );
}
