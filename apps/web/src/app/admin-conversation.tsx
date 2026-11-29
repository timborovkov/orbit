'use client';

import { type ReactNode, useMemo, useState } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai';
import { ArrowUp } from 'lucide-react';

import { PendingRunRefresh } from '@/app/pending-run-refresh';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import { Message, MessageContent } from '@/components/ai-elements/message';
import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
} from '@/components/ai-elements/prompt-input';
import type { AdminChatMessage } from '@/lib/admin-chat-message';

export function AdminConversation({
  agentId,
  name,
  runId,
  lastTurn,
  pending,
  writable,
  enabled,
  children,
}: {
  agentId: string;
  name: string;
  runId?: string;
  lastTurn: string | null;
  pending: boolean;
  writable: boolean;
  enabled: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(runId ? 'Why did you make this decision?' : '');
  const [notice, setNotice] = useState('');
  const [submittedFrom, setSubmittedFrom] = useState<string | null>();
  const transport = useMemo(
    () =>
      new DefaultChatTransport<AdminChatMessage>({
        api: `/api/agents/${agentId}/admin-chat`,
        prepareSendMessagesRequest: ({ body }) => ({ body: body ?? {} }),
      }),
    [agentId],
  );
  const { messages, sendMessage, status, setMessages, error } = useChat<AdminChatMessage>({
    transport,
    onData: (part) => {
      if (part.type === 'data-reply' && part.data.status === 'queued') setDraft('');
    },
    onFinish: () => router.refresh(),
    onError: () => router.refresh(),
  });

  const showLive = submittedFrom === lastTurn && !error && messages.length > 0;
  const busy = pending || status === 'submitted' || status === 'streaming' || showLive;
  function submit(value: string) {
    const question = value.trim();
    if (!question || busy || !enabled) return;
    setNotice('');
    setSubmittedFrom(lastTurn);
    setMessages([]);
    void sendMessage({ text: question }, { body: { question, lastTurn, runId } });
  }
  return (
    <>
      <ChatLog empty={!lastTurn && !showLive}>
        {children}
        {showLive && <LiveTurn name={name} messages={messages} />}
      </ChatLog>
      {writable && (
        <div className="playground-composer">
          <AdminPrompt
            agentId={agentId}
            runId={runId}
            draft={draft}
            onDraft={setDraft}
            submit={submit}
            disabled={!enabled || busy}
            notice={error?.message || notice}
            onAttachment={() => setNotice('Chat accepts text only.')}
          />
          <PendingRunRefresh active={pending} />
        </div>
      )}
    </>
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
  onAttachment,
}: {
  agentId: string;
  runId?: string;
  draft: string;
  onDraft: (text: string) => void;
  submit: (text: string) => void;
  disabled: boolean;
  notice: string;
  onAttachment: () => void;
}) {
  return (
    <>
      {runId && (
        <div className="flex flex-wrap gap-3">
          <Link className="person-source-link" href={`/agents/${agentId}?run=${runId}`}>
            Discussing run {runId.slice(0, 8)}
          </Link>
          <Link className="person-source-link" href={`/agents/${agentId}/chat`}>
            Remove run
          </Link>
        </div>
      )}
      <PromptInput className="playground-prompt" onSubmit={submit} onAttachment={onAttachment}>
        <PromptInputTextarea
          aria-label="Your message"
          placeholder="Ask about a decision or suggest a change…"
          maxLength={4000}
          value={draft}
          disabled={disabled}
          onChange={(event) => onDraft(event.target.value)}
        />
        <PromptInputFooter className="justify-end">
          <PromptInputSubmit
            aria-label="Send message"
            disabled={disabled || !draft.trim()}
            size="icon-sm"
            className="playground-submit"
          >
            <ArrowUp aria-hidden="true" />
          </PromptInputSubmit>
        </PromptInputFooter>
      </PromptInput>
      {notice && (
        <p role="alert" className="form-error">
          {notice}
        </p>
      )}
    </>
  );
}

function LiveTurn({ messages, name }: { messages: AdminChatMessage[]; name: string }) {
  const question = messages
    .find((message) => message.role === 'user')
    ?.parts.find((part) => part.type === 'text');
  const reply = messages
    .find((message) => message.role === 'assistant')
    ?.parts.find((part) => part.type === 'data-reply')?.data;
  return (
    <>
      <Message from="user">
        <MessageContent>
          <strong>You</strong>
          <p className="whitespace-pre-wrap wrap-anywhere">{question?.text}</p>
        </MessageContent>
      </Message>
      <Message from="assistant">
        <MessageContent>
          <strong>{name}</strong>
          <p className="whitespace-pre-wrap wrap-anywhere">
            {reply?.text ||
              (reply?.status === 'queued'
                ? 'Waiting for the worker…'
                : reply
                  ? 'Replying…'
                  : 'Sending…')}
          </p>
        </MessageContent>
      </Message>
    </>
  );
}

function ChatLog({ empty, children }: { empty: boolean; children: ReactNode }) {
  return (
    <div className="playground-chat-shell">
      <Conversation
        className="playground-conversation"
        aria-label="Private conversation"
        data-empty={empty || undefined}
      >
        <ConversationContent scrollClassName="max-h-[inherit] overflow-y-auto">
          {empty && (
            <ConversationEmptyState
              title="No messages yet"
              description="Start here, or open a run in History to ask about a specific decision."
            />
          )}
          {children}
        </ConversationContent>
        <ConversationScrollButton aria-label="Scroll to latest message" />
      </Conversation>
    </div>
  );
}
