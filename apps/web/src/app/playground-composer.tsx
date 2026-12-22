import { ArrowUp, ShieldCheck } from 'lucide-react';

import {
  PromptInput,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from '@/components/ai-elements/prompt-input';
import { cn } from '@/lib/utils';

export function PlaygroundComposer({
  enabled,
  sending,
  draft,
  onDraftChange,
  error,
  onSubmit,
  onAttachment,
}: {
  enabled: boolean;
  sending: boolean;
  draft: string;
  onDraftChange: (value: string) => void;
  error: string;
  onSubmit: (input: string) => void;
  onAttachment: () => void;
}) {
  return (
    <div className="playground-composer">
      <PromptInput
        className={cn('playground-prompt', !enabled && 'is-disabled')}
        onAttachment={onAttachment}
        onSubmit={onSubmit}
      >
        <PromptInputTextarea
          aria-label="Message or post"
          placeholder="Write or paste a message…"
          disabled={!enabled || sending}
          maxLength={16000}
          value={draft}
          onChange={(event) => {
            onDraftChange(event.target.value);
          }}
          className="resize-none border-0 bg-transparent shadow-none focus-visible:border-0 focus-visible:ring-0"
        />
        <PromptInputFooter>
          <PromptInputTools>
            <p className="simulation-note">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>
                Nothing is sent. Each try uses a little of the agent’s AI budget and its last saved
                brief.
              </span>
            </p>
          </PromptInputTools>
          <PromptInputSubmit
            disabled={!enabled || sending || !draft.trim()}
            size="icon-sm"
            className="playground-submit"
          >
            <ArrowUp className="size-4" aria-hidden="true" />
          </PromptInputSubmit>
        </PromptInputFooter>
      </PromptInput>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
