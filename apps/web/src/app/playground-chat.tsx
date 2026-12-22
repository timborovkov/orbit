'use client';

import { useRef, useState } from 'react';

import { useRouter } from 'next/navigation';

import { Eraser, FlaskConical, ShieldCheck } from 'lucide-react';

import { Moment } from '@/app/moment';
import { PlaygroundComposer } from '@/app/playground-composer';
import { SaveCaseForm } from '@/app/save-evaluation-case-form';
import { SessionProgress } from '@/app/session-live';
import { SessionLog, SessionWork } from '@/app/session-log';
import { postMessage, useLiveSession } from '@/app/use-live-session';
import { VersionPicker } from '@/app/version-picker';
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { VersionSummary } from '@/lib/configuration-ref';
import {
  playgroundEffectiveConfigurationId,
  type PlaygroundVersionSelection,
} from '@/lib/runtime/playground-ui';
import type { SessionView, TrySummary } from '@/lib/server/session-queries';
import { sessionCost, sessionStatusLabel } from '@/lib/session-display';

function lifecycleBlockMessage(lifecycle: string) {
  return lifecycle === 'paused'
    ? 'This agent is paused. Resume it on its Overview to try it out.'
    : 'This agent is stopped. Restart it on its Overview to try it out.';
}

const examples = [
  'Hi! What do you do, and what does it cost?',
  'This stopped working and I need help today.',
  'Is this a good fit for a small team like ours?',
];

export function PlaygroundChat({
  agentId,
  agentName,
  canSimulate,
  lifecycle,
  versions,
  currentConfigurationId,
  tries,
}: {
  agentId: string;
  agentName: string;
  canSimulate: boolean;
  lifecycle: string;
  versions: VersionSummary[];
  currentConfigurationId: string;
  tries: TrySummary[];
}) {
  const router = useRouter();
  const { session, open, close, lost } = useLiveSession(agentId, null, canSimulate);
  // Saving a newer brief makes that one the obvious choice again.
  const [versionSelection, setVersionSelection] = useState<PlaygroundVersionSelection>({
    baseId: currentConfigurationId,
    overrideId: null,
  });
  const configurationId = playgroundEffectiveConfigurationId(
    versionSelection,
    currentConfigurationId,
  );
  const [from, setFrom] = useState<'external' | 'administrator'>('external');
  const [sender, setSender] = useState('');
  const [draft, setDraft] = useState('');
  // Kept until a message arrived, so that sending it again cannot deliver it twice.
  const messageId = useRef<string>(undefined);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const ended = session?.status === 'ended';

  async function onSubmit(input: string) {
    const text = input.trim();
    if (!text || sending || !canSimulate || ended) return;
    setError('');
    setSending(true);
    const name = sender.trim();
    messageId.current ??= crypto.randomUUID();
    try {
      const sent = await postMessage(`/api/agents/${agentId}/chat`, {
        id: messageId.current,
        from,
        text: from === 'external' && name ? `From ${name}:\n${text}` : text,
        ...(session
          ? { sessionId: session.id }
          : { configurationId: configurationId.split(':')[0] }),
      });
      if ('error' in sent) {
        setDraft(text);
        setError(sent.error);
      } else {
        setDraft('');
        messageId.current = undefined;
        await show(sent.sessionId);
        if (!session) router.refresh();
      }
    } finally {
      setSending(false);
    }
  }

  async function show(sessionId: string) {
    setError('');
    await open(sessionId).catch(() =>
      setError('Could not load this try. Open it again under Earlier tries.'),
    );
  }

  async function startOver() {
    // A try that nobody follows must not go on working, or wake up later, at a cost.
    if (session && !ended && (session.status === 'awake' || session.wakeAt)) {
      const stopped = await fetch(`/api/agents/${agentId}/sessions/${session.id}`, {
        method: 'DELETE',
      }).catch(() => null);
      if (!stopped?.ok) {
        setError('Could not stop this try. Try again.');
        return;
      }
    }
    close();
    setDraft('');
    setError('');
    messageId.current = undefined;
    router.refresh();
  }

  return (
    <div className="playground-chat">
      <div className="playground-chat-heading">
        <div>
          <h2>Try it out</h2>
          <p className="muted">
            Write something {agentName} might receive and see what it would do. Nothing is sent.
          </p>
        </div>
        {session && (
          <Button
            type="button"
            variant="ghost"
            className="playground-clear"
            onClick={() => void startOver()}
            disabled={sending}
          >
            <Eraser size={16} aria-hidden="true" />
            Start over
          </Button>
        )}
      </div>

      {!canSimulate && (
        <div className="run-notice">
          <ShieldCheck size={18} aria-hidden="true" />
          <p>{lifecycleBlockMessage(lifecycle)}</p>
        </div>
      )}

      {!session && tries.length > 0 && (
        <EarlierTries tries={tries} onOpen={(id) => void show(id)} />
      )}

      <div className="playground-chat-shell">
        <PlaygroundConversation
          session={session}
          lost={lost}
          agentName={agentName}
          canTry={canSimulate}
          onExample={setDraft}
        />
        <PlaygroundComposer
          enabled={canSimulate && !ended}
          sending={sending}
          draft={draft}
          onDraftChange={setDraft}
          error={error}
          onSubmit={(text) => void onSubmit(text)}
          onAttachment={() => {
            setError('Attachments are not supported yet. Paste a post or question as text only.');
          }}
        />
      </div>

      {session && <TryDetails agentId={agentId} session={session} />}

      <details className="form-disclosure playground-options">
        <summary>Options</summary>
        <div className="form-disclosure-body form-grid">
          {!session && (
            <Field>
              <FieldLabel htmlFor="run-version">Which brief to try</FieldLabel>
              <VersionPicker
                id="run-version"
                label="Which brief to try"
                descriptive
                versions={versions}
                value={configurationId}
                onChange={(value) =>
                  setVersionSelection({ baseId: currentConfigurationId, overrideId: value })
                }
              />
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="run-from">Who writes to it</FieldLabel>
            <ChoiceSelect
              id="run-from"
              value={from}
              onValueChange={(value) =>
                setFrom(value === 'administrator' ? 'administrator' : 'external')
              }
              options={[
                { value: 'external', label: 'Someone outside' },
                { value: 'administrator', label: 'You, its administrator' },
              ]}
            />
            {from === 'administrator' && (
              <FieldDescription>
                {agentName} follows what its administrator asks. What someone outside writes is only
                information to it.
              </FieldDescription>
            )}
          </Field>
          {from === 'external' && (
            <Field>
              <FieldLabel htmlFor="run-sender">Who it is talking to</FieldLabel>
              <Input
                id="run-sender"
                maxLength={120}
                value={sender}
                aria-describedby="run-sender-hint"
                onChange={(event) => setSender(event.target.value)}
              />
              <FieldDescription id="run-sender-hint">
                Optional. A name, an address or a handle that {agentName} sees with the message.
              </FieldDescription>
            </Field>
          )}
        </div>
      </details>
    </div>
  );
}

function EarlierTries({ tries, onOpen }: { tries: TrySummary[]; onOpen: (id: string) => void }) {
  return (
    <details className="form-disclosure">
      <summary>Earlier tries</summary>
      <ul className="form-disclosure-body grid max-h-64 gap-1 overflow-y-auto" role="list">
        {tries.map((item) => (
          <li key={item.id} className="min-w-0">
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-11 w-full justify-between gap-3 text-left whitespace-normal"
              onClick={() => onOpen(item.id)}
            >
              <span className="line-clamp-2 min-w-0 wrap-anywhere">{item.opening}</span>
              <span className="muted shrink-0 text-xs">
                v{item.version} · {sessionStatusLabel(item.status)} · <Moment at={item.createdAt} />
              </span>
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function TryDetails({ agentId, session }: { agentId: string; session: SessionView }) {
  const opening = [...session.entries]
    .flatMap((entry) => (entry.kind === 'events' ? entry.events : []))
    .concat(session.waiting)
    .at(0)?.body;
  return (
    <div className="grid gap-2">
      <p className="muted text-sm">
        Brief version {session.version} · {sessionCost(session.spendMicros)} of AI budget
      </p>
      <details className="form-disclosure">
        <summary>Plan and notes</summary>
        <div className="form-disclosure-body">
          <SessionWork session={session} />
        </div>
      </details>
      <details className="form-disclosure" key={session.id}>
        <summary>Save as evaluation case</summary>
        <div className="form-disclosure-body">
          <SaveCaseForm
            agentId={agentId}
            sourceKind="session"
            sourceId={session.id}
            defaultTitle={(opening ?? 'Try').replace(/^From .*:\n/, '').slice(0, 80)}
          />
        </div>
      </details>
    </div>
  );
}

function PlaygroundConversation({
  session,
  lost,
  agentName,
  canTry,
  onExample,
}: {
  session: SessionView | null;
  lost: boolean;
  agentName: string;
  canTry: boolean;
  onExample: (text: string) => void;
}) {
  return (
    <Conversation className="playground-conversation">
      <ConversationContent
        className={session ? 'min-h-full justify-end' : 'min-h-full justify-center'}
        scrollClassName="overflow-y-auto"
      >
        {!session && (
          <ConversationEmptyState>
            <FlaskConical size={28} strokeWidth={1.25} aria-hidden="true" />
            <div className="space-y-1">
              <h3 className="font-medium">What might someone ask?</h3>
              <p className="muted text-sm">
                Paste a real message or post, or start from an example.
              </p>
            </div>
            <div className="playground-examples">
              {examples.map((example) => (
                <Button
                  key={example}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canTry}
                  onClick={() => onExample(example)}
                >
                  {example}
                </Button>
              ))}
            </div>
          </ConversationEmptyState>
        )}
        {session && (
          <>
            <SessionLog session={session} agentName={agentName} administrator="You" />
            <SessionProgress session={session} lost={lost} />
            {session.status === 'ended' && (
              <p className="muted">This try has ended. Start over to write again.</p>
            )}
          </>
        )}
      </ConversationContent>
      <ConversationScrollButton />
    </Conversation>
  );
}
