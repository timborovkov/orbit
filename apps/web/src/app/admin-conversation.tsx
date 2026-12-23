'use client';

import { type ReactNode, useState } from 'react';

import Link from 'next/link';

import { ArrowUp } from 'lucide-react';

import { ChatConfigCard } from '@/app/chat-config-card';
import { SessionProgress } from '@/app/session-live';
import { SessionLog } from '@/app/session-log';
import { postMessage, useLiveSession } from '@/app/use-live-session';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import {
  PromptInput,
  PromptInputSubmit,
  PromptInputTextarea,
} from '@/components/ai-elements/prompt-input';
import { agentLinks } from '@/lib/agent-links';
import type { SessionLogProposal, SessionView } from '@/lib/server/session-queries';

export function AdminConversation({
  agentId,
  name,
  runId,
  firstDraft = '',
  currentVersion,
  past,
  open,
  writable,
  enabled,
}: {
  agentId: string;
  name: string;
  runId?: string;
  /** What the page that led here suggests writing. Nothing is sent until the reader sends it. */
  firstDraft?: string;
  currentVersion: number;
  past: SessionView[];
  open: SessionView | null;
  writable: boolean;
  enabled: boolean;
}) {
  const live = useLiveSession(agentId, open, enabled);
  const [draft, setDraft] = useState(runId ? 'Why did you make this decision?' : firstDraft);
  // Kept until this text arrived, so that sending it again cannot deliver it twice.
  const [messageId, setMessageId] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);

  async function submit(value: string) {
    const question = value.trim();
    if (!question || sending || !enabled) return;
    setNotice('');
    setSending(true);
    try {
      const sent = await postMessage(`/api/agents/${agentId}/admin-chat`, {
        id: messageId,
        text: runId ? `Run ${runId}\n\n${question}` : question,
      });
      if ('error' in sent) {
        setDraft(question);
        setNotice(sent.error);
      } else {
        setDraft('');
        setMessageId(crypto.randomUUID());
        await live
          .open(sent.sessionId)
          .catch(() => setNotice('Your message was sent. Reload the page to see the reply.'));
      }
    } finally {
      setSending(false);
    }
  }

  const card = (proposal: SessionLogProposal) => (
    <ChatConfigCard agentId={agentId} currentVersion={currentVersion} proposal={proposal} />
  );
  const { session } = live;
  return (
    <div className="conversation-shell">
      <ChatLog name={name} empty={!past.length && !session}>
        {[...past, ...(session ? [session] : [])].map((part) => (
          <SessionLog
            key={part.id}
            session={part}
            agentName={name}
            administrator="You"
            renderProposal={card}
          />
        ))}
        {session && <SessionProgress session={session} lost={live.lost} />}
      </ChatLog>
      {writable && (
        <div className="conversation-foot">
          <AdminPrompt
            agentId={agentId}
            runId={runId}
            draft={draft}
            onDraft={(text) => {
              setDraft(text);
              setMessageId(crypto.randomUUID());
            }}
            submit={(text) => void submit(text)}
            disabled={!enabled || sending}
            notice={notice}
            hint={`Ask ${name} something, or tell it what to change`}
            onAttachment={() => setNotice('Chat accepts text only.')}
          />
        </div>
      )}
    </div>
  );
}

function AdminPrompt({
  agentId,
  runId,
  draft,
  onDraft,
  submit,
  disabled,
  notice,
  hint,
  onAttachment,
}: {
  agentId: string;
  runId?: string;
  draft: string;
  onDraft: (text: string) => void;
  submit: (text: string) => void;
  disabled: boolean;
  notice: string;
  hint: string;
  onAttachment: () => void;
}) {
  return (
    <>
      {runId && (
        <p className="conversation-topic">
          About <Link href={agentLinks.run(agentId, runId)}>one piece of its work</Link>
          <Link href={agentLinks.chat(agentId)}>Ask about something else</Link>
        </p>
      )}
      <PromptInput className="composer" onSubmit={submit} onAttachment={onAttachment}>
        <PromptInputTextarea
          aria-label="Your message"
          placeholder={hint}
          rows={1}
          maxLength={16_000}
          value={draft}
          disabled={disabled}
          onChange={(event) => onDraft(event.target.value)}
        />
        <PromptInputSubmit
          aria-label="Send message"
          disabled={disabled || !draft.trim()}
          size="icon-sm"
          className="composer-send"
        >
          <ArrowUp aria-hidden="true" />
        </PromptInputSubmit>
      </PromptInput>
      {notice && (
        <p role="alert" className="form-error">
          {notice}
        </p>
      )}
    </>
  );
}

function ChatLog({ name, empty, children }: { name: string; empty: boolean; children: ReactNode }) {
  return (
    <Conversation className="conversation-log" aria-label="Private conversation">
      <ConversationContent
        className={empty ? 'min-h-full px-0 justify-center' : 'min-h-full px-0 justify-end'}
        scrollClassName="overflow-y-auto"
      >
        {empty && (
          <ConversationEmptyState
            title={`Talk to ${name}`}
            description="Ask what it is doing or why. Tell it what to change, and it passes that on to its work."
          />
        )}
        {children}
      </ConversationContent>
      <ConversationScrollButton aria-label="Scroll to latest message" />
    </Conversation>
  );
}
