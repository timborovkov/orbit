'use client';

import { type ReactElement, useRef, useState } from 'react';

import { useRouter } from 'next/navigation';

import { Plus } from 'lucide-react';

import { addCase, startComparison } from '@/actions/evaluation';
import { VersionPicker } from '@/app/version-picker';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import type { VersionSummary } from '@/lib/configuration-ref';

/** Writes a test case by hand. Real ones are saved from where the agent received them. */
export function AddTestCase({
  agents,
  agentId,
}: {
  agents: { id: string; name: string }[];
  agentId?: string;
}) {
  return (
    <EditPanel
      title="Add a test case"
      saveLabel="Add"
      action={addCase}
      trigger={
        <Button type="button">
          <Plus size={16} aria-hidden="true" />
          Add test case
        </Button>
      }
    >
      <Field>
        <FieldLabel htmlFor="case-agent">Agent</FieldLabel>
        <ChoiceSelect
          id="case-agent"
          name="agentId"
          defaultValue={agents.some(({ id }) => id === agentId) ? agentId : agents[0]?.id}
          options={agents.map(({ id, name }) => ({ value: id, label: name }))}
        />
      </Field>
      <WorkspaceField id="case-name" name="title" label="Name" required maxLength={200} />
      <Field>
        <FieldLabel htmlFor="case-text">What someone writes to the agent</FieldLabel>
        <Textarea id="case-text" name="text" required rows={6} maxLength={16000} />
      </Field>
    </EditPanel>
  );
}

const known = (versions: VersionSummary[], ref: string) =>
  versions.some(({ id }) => id === ref.split(':')[0]);

/** Why two versions cannot be compared yet, in words. */
function comparisonBlocker(versions: VersionSummary[], left: string, right: string) {
  if (versions.length < 2)
    return 'This agent has one version so far. Change its Brief to get another one to compare.';
  if (!known(versions, left) || !known(versions, right))
    return 'A selected version is unavailable. Choose another one.';
  if (left.split(':')[0] === right.split(':')[0]) return 'Choose two different versions.';
  return null;
}

/** Lets two versions of an agent answer a test case. Nothing is sent to anyone. */
export function RunTestCase({
  agentId,
  cases,
  versions,
  left,
  right,
  trigger,
  onClosePath,
}: {
  agentId: string;
  /** One case, or those to choose from. */
  cases: { id: string; title: string }[];
  versions: VersionSummary[];
  left?: string;
  right?: string;
  trigger?: ReactElement;
  /** Open at once, because a link asked for it, and go here when it is closed. */
  onClosePath?: string;
}) {
  const router = useRouter();
  const started = useRef(false);
  const [leftRef, setLeft] = useState(left ?? versions.at(1)?.id ?? versions.at(0)?.id ?? '');
  const [rightRef, setRight] = useState(right ?? versions.at(0)?.id ?? '');
  const blocker = comparisonBlocker(versions, leftRef, rightRef);
  return (
    <EditPanel
      title={cases.length === 1 ? `Run “${cases[0].title}”` : 'Run a test case'}
      description="Both versions answer the same thing. Nothing is sent to anyone."
      saveLabel="Run"
      trigger={trigger}
      {...(onClosePath && {
        open: true,
        onOpenChange: (open: boolean) => {
          // After a start the way leads to the result, not back.
          if (!open && !started.current) router.replace(onClosePath, { scroll: false });
        },
      })}
      action={async (form) => {
        if (blocker) return { error: blocker };
        const result = await startComparison(form);
        if ('error' in result) return { error: result.error };
        started.current = true;
        router.push(`/evaluations/${result.comparisonId}`);
        return { message: 'Both versions are answering' };
      }}
    >
      <input type="hidden" name="agentId" value={agentId} />
      {cases.length === 1 ? (
        <input type="hidden" name="caseId" value={cases[0].id} />
      ) : (
        <Field>
          <FieldLabel htmlFor="run-case">Test case</FieldLabel>
          <ChoiceSelect
            id="run-case"
            name="caseId"
            options={cases.map(({ id, title }) => ({ value: id, label: title }))}
          />
        </Field>
      )}
      {(
        [
          ['left', 'Version', leftRef, setLeft],
          ['right', 'Compared with', rightRef, setRight],
        ] as const
      ).map(([side, label, ref, setRef]) => (
        <Field key={side}>
          <FieldLabel htmlFor={`run-${side}`}>{label}</FieldLabel>
          <input type="hidden" name={`${side}ConfigurationId`} value={ref.split(':')[0]} />
          <input type="hidden" name={`${side}Tag`} value={ref.split(':')[1] ?? ''} />
          <VersionPicker
            id={`run-${side}`}
            label={label}
            value={ref}
            versions={versions}
            onChange={setRef}
          />
        </Field>
      ))}
      {blocker && (
        <p className="muted" role="status">
          {blocker}
        </p>
      )}
    </EditPanel>
  );
}
