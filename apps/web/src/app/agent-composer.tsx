'use client';

import { useRef, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { ArrowUp } from 'lucide-react';

import { sendMissionMessage } from '@/actions/mission';
import { postMessage } from '@/app/use-live-session';
import {
  PromptInput,
  PromptInputSubmit,
  PromptInputTextarea,
} from '@/components/ai-elements/prompt-input';
import { useToast } from '@/components/ui/toast';
import { agentLinks } from '@/lib/agent-links';

const hints = {
  chat: (name: string) => `Ask ${name} something, or tell it what to change`,
  paused: (name: string) => `Leave ${name} a message for when you resume it`,
  unconnected: (name: string) => `Leave ${name} a message for when its AI model is connected`,
};

/**
 * The one place to write to an agent. A message opens the chat with it. An agent that cannot
 * answer now keeps the message for its work, and reads it once it can.
 */
export function AgentComposer({
  agentId,
  name,
  mode,
}: {
  agentId: string;
  name: string;
  mode: keyof typeof hints;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  // Kept until a message arrived, so that sending it again cannot deliver it twice.
  const messageId = useRef<string>(undefined);
  const hint = hints[mode](name);

  function submit(input: string) {
    const text = input.trim();
    if (!text || pending) return;
    startTransition(async () => {
      setError('');
      if (mode === 'chat') {
        messageId.current ??= crypto.randomUUID();
        const sent = await postMessage(`/api/agents/${agentId}/admin-chat`, {
          id: messageId.current,
          text,
        });
        if ('error' in sent) {
          setError(sent.error);
          return;
        }
        router.push(agentLinks.chat(agentId));
        return;
      }
      const form = new FormData();
      form.set('agentId', agentId);
      form.set('text', text);
      try {
        const result = await sendMissionMessage(form);
        if ('error' in result) {
          setError(result.error);
          return;
        }
        setDraft('');
        toast(result.message);
      } catch {
        setError('Could not reach Orbit. Send it again.');
      }
    });
  }

  return (
    <div className="agent-composer">
      <PromptInput
        className="composer"
        onSubmit={submit}
        onAttachment={() => {
          setError('Messages are text only.');
        }}
      >
        <PromptInputTextarea
          aria-label={hint}
          placeholder={hint}
          rows={1}
          maxLength={16_000}
          value={draft}
          readOnly={pending}
          onChange={(event) => {
            setDraft(event.target.value);
            messageId.current = undefined;
          }}
        />
        <PromptInputSubmit
          aria-label="Send message"
          size="icon-sm"
          className="composer-send"
          disabled={pending || !draft.trim()}
        >
          <ArrowUp aria-hidden="true" />
        </PromptInputSubmit>
      </PromptInput>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
