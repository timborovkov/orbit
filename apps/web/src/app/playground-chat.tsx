'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useRouter } from 'next/navigation';

import { ArrowUp, Ellipsis } from 'lucide-react';

import { Moment } from '@/app/moment';
import { SaveCaseForm } from '@/app/save-evaluation-case-form';
import { SessionProgress } from '@/app/session-live';
import { SessionLog, SessionWork } from '@/app/session-log';
import { hasOpenTask, postMessage, useLiveSession } from '@/app/use-live-session';
import { VersionPicker } from '@/app/version-picker';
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
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Sheet, SheetClose, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import type { VersionSummary } from '@/lib/configuration-ref';
import {
  playgroundEffectiveConfigurationId,
  type PlaygroundVersionSelection,
} from '@/lib/runtime/playground-ui';
import type { SessionView, TrySummary } from '@/lib/server/session-queries';
import { sessionCost, sessionStatusLabel } from '@/lib/session-display';

function lifecycleBlockMessage(lifecycle: string) {
  return lifecycle === 'paused'
    ? 'This agent is paused. Resume it from its status to try it out.'
    : 'This agent is stopped. Change its status at the top to try it out.';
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
  const [writer, setWriter] = useState<Writer>({ from: 'external', sender: '' });
  const [draft, setDraft] = useState('');
  // Kept until this message arrived, so that sending it again cannot deliver it twice. Whatever
  // changes the message, its writer or the brief makes it another one.
  const messageId = useRef<string>(undefined);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const ended = session?.status === 'ended';
  const canWrite = canSimulate && !ended && !sending;
  // Changes once per finished answer.
  const answered =
    session && session.status !== 'awake' && !session.waiting.length
      ? `${session.id}:${session.entries.at(-1)?.seq}`
      : null;

  // A finished try is a setup step, which the server renders above this page.
  useEffect(() => {
    if (answered) router.refresh();
  }, [answered, router]);

  function changeDraft(text: string) {
    setDraft(text);
    messageId.current = undefined;
  }

  async function onSubmit(input: string) {
    const text = input.trim();
    if (!text || !canWrite) return;
    setError('');
    setSending(true);
    const { from } = writer;
    const name = writer.sender.trim();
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
      setError('Could not load this try. Open it again from Earlier tries.'),
    );
  }

  async function startOver() {
    // A try that nobody follows must not go on working, or wake up later, at a cost.
    if (
      session &&
      !ended &&
      (session.status === 'awake' || session.wakeAt || hasOpenTask(session))
    ) {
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
    <section id="simulation" className="conversation-page" aria-labelledby="try-heading">
      <header className="conversation-heading">
        <h2 id="try-heading">Try it out</h2>
        <p>Nothing is sent.</p>
        <div>
          {!session && tries.length > 0 && (
            <EarlierTries tries={tries} onOpen={(id) => void show(id)} />
          )}
          {session && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void startOver()}
                disabled={sending}
              >
                Start over
              </Button>
              <TryMenu key={session.id} agentId={agentId} session={session} />
            </>
          )}
        </div>
      </header>

      {!canSimulate && <p className="run-notice">{lifecycleBlockMessage(lifecycle)}</p>}

      <div className="conversation-shell">
        <PlaygroundConversation
          session={session}
          lost={lost}
          agentName={agentName}
          canTry={canWrite}
          onExample={changeDraft}
        />
        <div className="conversation-foot">
          <PromptInput
            className="composer"
            onAttachment={() => {
              setError('Paste a post or question as text. Files cannot be added.');
            }}
            onSubmit={(text) => void onSubmit(text)}
          >
            <PromptInputTextarea
              aria-label="Message or post"
              placeholder={`Write something ${agentName} might receive`}
              rows={1}
              disabled={!canWrite}
              maxLength={16_000}
              value={draft}
              onChange={(event) => {
                changeDraft(event.target.value);
              }}
            />
            <PromptInputSubmit
              disabled={!canWrite || !draft.trim()}
              size="icon-sm"
              className="composer-send"
            >
              <ArrowUp aria-hidden="true" />
            </PromptInputSubmit>
          </PromptInput>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <TryOptions
            agentName={agentName}
            writer={writer}
            onWriter={(changed) => {
              setWriter(changed);
              messageId.current = undefined;
            }}
            otherVersion={!session && versionSelection.overrideId !== null}
            version={
              !session && (
                <VersionPicker
                  id="run-version"
                  label="Which brief to try"
                  descriptive
                  versions={versions}
                  value={configurationId}
                  onChange={(value) => {
                    setVersionSelection({ baseId: currentConfigurationId, overrideId: value });
                    messageId.current = undefined;
                  }}
                />
              )
            }
          />
        </div>
      </div>
    </section>
  );
}

interface Writer {
  from: 'external' | 'administrator';
  /** A name or handle of someone outside. */
  sender: string;
}

/** Who writes and to which brief, said in words. Changing it takes a panel. */
function TryOptions({
  agentName,
  writer: { from, sender },
  onWriter,
  version,
  otherVersion,
}: {
  agentName: string;
  writer: Writer;
  onWriter: (writer: Writer) => void;
  /** Chooses the brief. A try that has started keeps its own. */
  version: ReactNode;
  otherVersion: boolean;
}) {
  return (
    <Sheet>
      <p className="conversation-topic">
        From {from === 'administrator' ? 'you' : sender.trim() || 'someone outside'}
        {otherVersion && ', to another version of its brief'}
        <SheetTrigger asChild>
          <button type="button">Change</button>
        </SheetTrigger>
      </p>
      <SheetContent title="Options for this try">
        <div className="sheet-body">
          <Field>
            <FieldLabel htmlFor="run-from">Who writes to it</FieldLabel>
            <ChoiceSelect
              id="run-from"
              value={from}
              onValueChange={(value) => {
                onWriter({
                  from: value === 'administrator' ? 'administrator' : 'external',
                  sender,
                });
              }}
              options={[
                { value: 'external', label: 'Someone outside' },
                { value: 'administrator', label: 'You, its administrator' },
              ]}
            />
            {from === 'administrator' && (
              <FieldDescription>
                {agentName} follows what you ask. What someone outside writes is only information to
                it.
              </FieldDescription>
            )}
          </Field>
          {from === 'external' && (
            <Field>
              <FieldLabel htmlFor="run-sender">Their name or handle (optional)</FieldLabel>
              <Input
                id="run-sender"
                maxLength={120}
                value={sender}
                onChange={(event) => {
                  onWriter({ from, sender: event.target.value });
                }}
              />
            </Field>
          )}
          {version && (
            <Field>
              <FieldLabel htmlFor="run-version">Which brief to try</FieldLabel>
              {version}
            </Field>
          )}
        </div>
        <div className="sheet-footer">
          <SheetClose asChild>
            <Button type="button">Done</Button>
          </SheetClose>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function EarlierTries({ tries, onOpen }: { tries: TrySummary[]; onOpen: (id: string) => void }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          Earlier tries
        </Button>
      </SheetTrigger>
      <SheetContent title="Earlier tries">
        <ul className="try-list" role="list">
          {tries.map((item) => (
            <li key={item.id}>
              <SheetClose asChild>
                <button type="button" onClick={() => onOpen(item.id)}>
                  <span>{item.opening}</span>
                  <small>
                    <Moment at={item.createdAt} /> · {sessionStatusLabel(item.status)}
                  </small>
                </button>
              </SheetClose>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}

/** What is worth knowing or keeping about this try, out of the way of the conversation. */
function TryMenu({ agentId, session }: { agentId: string; session: SessionView }) {
  const [panel, setPanel] = useState<'work' | 'case'>();
  const opening = [...session.entries]
    .flatMap((entry) => (entry.kind === 'events' ? entry.events : []))
    .concat(session.waiting)
    .at(0)?.body;
  const close = (open: boolean) => {
    if (!open) setPanel(undefined);
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="More about this try">
            <Ellipsis size={18} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="library-menu">
          <DropdownMenuItem onSelect={() => setPanel('work')}>Plan and notes</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setPanel('case')}>Save as test case</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Sheet open={panel === 'work'} onOpenChange={close}>
        <SheetContent
          size="wide"
          title="Plan and notes"
          description={`Version ${session.version} of the brief. This try cost ${sessionCost(session.spendMicros)}.`}
        >
          <div className="sheet-body">
            <SessionWork session={session} />
          </div>
        </SheetContent>
      </Sheet>
      <SaveCaseForm
        agentId={agentId}
        sourceKind="session"
        sourceId={session.id}
        defaultTitle={(opening ?? 'Try').replace(/^From .*:\n/, '').slice(0, 80)}
        trigger={null}
        open={panel === 'case'}
        onOpenChange={close}
      />
    </>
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
    <Conversation className="conversation-log">
      <ConversationContent
        className={session ? 'min-h-full px-0 justify-end' : 'min-h-full px-0 justify-center'}
        scrollClassName="overflow-y-auto"
      >
        {!session && (
          <ConversationEmptyState>
            <h3 className="font-medium">What might someone ask {agentName}?</h3>
            <div className="try-examples">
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
