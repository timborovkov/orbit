'use client';

import { useId, useState } from 'react';

import Link from 'next/link';

import { correctMemory, removeMemory } from '@/actions/memory';
import { Moment } from '@/app/moment';
import { useHydrated } from '@/app/use-hydrated';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EditPanel } from '@/components/edit-panel';
import { SettingRow } from '@/components/setting-row';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { agentLinks } from '@/lib/agent-links';
import {
  type MemoryRef,
  type PersonMemoryField,
  personMemoryLabels,
} from '@/lib/runtime/memory/types';

export type LearnedMemory = MemoryRef & {
  subject: string;
  topic: string;
  fact: string;
  noteKind: string | null;
  personField: PersonMemoryField | null;
  personValue: string | null;
  personId: string | null;
  learnedAt: string;
  expiresOn: string | null;
  reviewOn: string | null;
  correctedBy: string | null;
  correctedAt: string | null;
};

function Forget({ agentId, item }: { agentId: string; item: LearnedMemory }) {
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="danger-action"
        onClick={() => {
          setAsking(true);
        }}
      >
        Forget this
      </Button>
      <ConfirmDialog
        open={asking}
        title="Forget this?"
        description="The agent no longer remembers it. Where it learned it stays in Orbit."
        confirmLabel="Forget"
        pendingLabel="Forgetting…"
        onClose={() => {
          setAsking(false);
        }}
        onConfirm={async () => {
          const form = new FormData();
          form.set('agentId', agentId);
          form.set('id', item.id);
          form.set('revision', item.revision);
          try {
            const result = await removeMemory(form);
            if ('error' in result) toast(result.error, { variant: 'error' });
            else toast('Forgotten');
          } catch {
            toast('Unable to forget this. Try again.', { variant: 'error' });
          }
        }}
      />
    </>
  );
}

/** What the agent learned, as sentences. One opens to be corrected, checked or forgotten. */
export function MemoryList({
  agentId,
  items,
  today,
}: {
  agentId: string;
  items: LearnedMemory[];
  today: string;
}) {
  const hydrated = useHydrated();
  const formId = useId();
  return items.map((item) => {
    const problem =
      item.expiresOn && item.expiresOn <= today
        ? 'No longer used, its time is over'
        : item.reviewOn && item.reviewOn <= today
          ? 'Check whether it still holds'
          : undefined;
    const field = (name: string) => `${formId}-${item.id}-${name}`;
    return (
      <EditPanel
        key={item.id}
        title={`About ${item.subject}`}
        action={correctMemory}
        aside={<Forget agentId={agentId} item={item} />}
        trigger={
          <SettingRow
            disabled={!hydrated}
            label={item.subject}
            value={
              <>
                <span className="memory-fact preserve-text">{item.fact}</span>
                <small className="memory-when" data-problem={Boolean(problem) || undefined}>
                  {problem ?? (
                    <>
                      Learned <Moment at={item.learnedAt} as="sentence" />
                    </>
                  )}
                </small>
              </>
            }
          />
        }
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="id" value={item.id} />
        <input type="hidden" name="revision" value={item.revision} />
        <Field>
          <FieldLabel htmlFor={field('fact')}>
            {item.personField ? personMemoryLabels[item.personField] : 'What it remembers'}
          </FieldLabel>
          {item.personField ? (
            <Input
              id={field('fact')}
              name="personValue"
              maxLength={120}
              required
              defaultValue={item.personValue ?? ''}
            />
          ) : (
            <Textarea
              id={field('fact')}
              name="fact"
              rows={4}
              maxLength={500}
              required
              defaultValue={item.fact}
            />
          )}
        </Field>
        <p className="memory-origin muted">
          {item.topic}
          {item.noteKind && `, ${item.noteKind}`}. Learned{' '}
          <Moment at={item.learnedAt} as="sentence" />.
          {item.correctedBy && item.correctedAt && (
            <>
              {' '}
              Corrected by {item.correctedBy === 'agent' ? 'the agent' : item.correctedBy}{' '}
              <Moment at={item.correctedAt} as="sentence" />.
            </>
          )}
        </p>
        <p className="memory-links">
          <Link className="text-action" href={agentLinks.memoryEvidence(agentId, item)}>
            Where it learned this
          </Link>
          {item.personId && (
            <Link className="text-action" href={`/people/${item.personId}?agent=${agentId}`}>
              {item.subject} in People
            </Link>
          )}
        </p>
        <details className="form-disclosure">
          <summary>More options</summary>
          <div className="form-disclosure-body">
            <Field>
              <FieldLabel htmlFor={field('expiry')}>Stop using it on</FieldLabel>
              <Input
                id={field('expiry')}
                type="date"
                name="expiresOn"
                defaultValue={item.expiresOn ?? ''}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={field('review')}>Remind me to check it on</FieldLabel>
              <Input
                id={field('review')}
                type="date"
                name="reviewOn"
                defaultValue={item.reviewOn ?? ''}
              />
            </Field>
          </div>
        </details>
      </EditPanel>
    );
  });
}
