import { Suspense } from 'react';

import { notFound } from 'next/navigation';

import { z } from 'zod';

import { AgentRefresh } from '@/app/agent-refresh';
import { EmailInbox } from '@/app/email-inbox';
import { LoadingStatus } from '@/app/loading-status';
import { OpenTarget } from '@/app/open-target';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { DmInbox } from '@/app/x-dm-inbox';
import { XReplyReviewTab } from '@/app/x-reply-review';
import { EmptyState } from '@/components/empty-state';
import { type AgentView, getAgent, getConversationViews } from '@/lib/server/agent-queries';
import { getEmailInbox } from '@/lib/server/email-queries';
import { getDmInbox } from '@/lib/server/x-dm';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';

interface Search {
  emailThread?: string;
  emailMessage?: string;
  emailPage?: string;
  messagePage?: string;
  dmThread?: string;
  dmIntent?: string;
  dmPage?: string;
  dmMessagePage?: string;
  replyPage?: string;
  replyHistory?: string;
  replyExample?: string;
}

const pageNumber = (value: string | undefined) =>
  z.coerce.number().int().min(1).max(100_000).safeParse(value).data ?? 1;
const recordId = (value: string | undefined) => z.uuid().safeParse(value).data;

async function EmailConversations({ id, search }: { id: string; search: Search }) {
  const page = pageNumber(search.emailPage);
  const inbox = await getEmailInbox(
    id,
    recordId(search.emailThread),
    page,
    pageNumber(search.messagePage),
    recordId(search.emailMessage),
  );
  return (
    <>
      <EmailInbox agentId={id} inbox={inbox} page={page} messagePage={inbox.messagePage} />
      <PendingRunRefresh active={inbox.pending} />
      <OpenTarget />
    </>
  );
}

async function DmConversations({
  id,
  search,
  view: { agent, globalPaused },
}: {
  id: string;
  search: Search;
  view: AgentView;
}) {
  const [inbox, { connection }] = await Promise.all([
    getDmInbox(
      id,
      recordId(search.dmThread),
      pageNumber(search.dmPage),
      pageNumber(search.dmMessagePage),
      recordId(search.dmIntent),
    ),
    getXReplyConnection(id),
  ]);
  return (
    <>
      <DmInbox
        agentId={id}
        inbox={inbox}
        username={connection?.username}
        canApprove={agent.lifecycle === 'live' && !globalPaused}
        page={inbox.threadPage}
        messagesPage={inbox.messagePage}
      />
      <OpenTarget />
    </>
  );
}

/** Email, direct messages and replies posted by hand, as far as the agent has them. */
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
  return (
    <div className="conversation-list">
      {views.xReplies && (
        <section id="x-replies">
          <Suspense fallback={<LoadingStatus>Loading replies…</LoadingStatus>}>
            <XReplyReviewTab
              agentId={id}
              enabled={view.agent.manualXReplyReview}
              page={search.replyPage}
              history={search.replyHistory}
              example={search.replyExample}
            />
            <OpenTarget />
          </Suspense>
        </section>
      )}
      {views.email && (
        <section id="email">
          <Suspense fallback={<LoadingStatus>Loading email…</LoadingStatus>}>
            <EmailConversations id={id} search={search} />
          </Suspense>
        </section>
      )}
      {views.dms && (
        <section id="dms">
          <Suspense fallback={<LoadingStatus>Loading messages…</LoadingStatus>}>
            <DmConversations id={id} search={search} view={view} />
          </Suspense>
        </section>
      )}
      {!Object.values(views).some(Boolean) && (
        <EmptyState title="No conversations yet">
          Email and direct messages appear here once {view.agent.name} may use them.
        </EmptyState>
      )}
      <AgentRefresh id={id} lifecycle={view.agent.lifecycle} />
    </div>
  );
}
