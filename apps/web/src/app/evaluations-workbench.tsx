'use client';

import { useId, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { startComparison } from '@/actions/evaluation';
import {
  type EvaluationCaseRow,
  type EvaluationComparisonRow,
  EvaluationLists,
} from '@/app/evaluation-lists';
import { VersionPicker } from '@/app/version-picker';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SubmitButton } from '@/components/ui/submit-button';
import type { VersionSummary as VersionRow } from '@/lib/configuration-ref';
function initialVersion(versions: VersionRow[], ref: string | undefined, index: number) {
  if (ref === undefined) return versions.at(index)?.id ?? versions.at(0)?.id ?? '';
  return typeof ref === 'string' && versions.some((v) => v.id === ref.split(':')[0]) ? ref : '';
}

function firstAgentId(agents: { id: string }[], preferred?: string) {
  if (preferred && agents.some((agent) => agent.id === preferred)) return preferred;
  return agents[0]?.id ?? '';
}

function comparisonBlocker(
  agentCount: number,
  caseCount: number,
  versionCount: number,
  left: string,
  right: string,
): string | null {
  if (agentCount === 0) return 'Create an agent before starting a comparison.';
  if (caseCount === 0) {
    return 'Save a run or inbound message as a case for this agent before comparing.';
  }
  if (versionCount < 2) {
    return 'This agent needs at least two configuration versions. Save a configuration change to create another.';
  }
  if (!left || !right)
    return 'A selected version is unavailable. Choose a replacement before starting the comparison.';
  if (left.split(':')[0] === right.split(':')[0])
    return 'Choose two different configuration versions.';
  return null;
}

function versionsFor(versions: VersionRow[], agentId: string) {
  return versions.filter((row) => row.agentId === agentId);
}

export function EvaluationsWorkbench({
  agentId,
  initialCase,
  initialLeft,
  initialRight,
  agents,
  cases,
  comparisons,
  versions,
}: {
  agentId?: string;
  initialCase?: string;
  initialLeft?: string;
  initialRight?: string;
  agents: { id: string; name: string }[];
  cases: EvaluationCaseRow[];
  comparisons: EvaluationComparisonRow[];
  versions: VersionRow[];
}) {
  const formId = useId();
  const router = useRouter();
  const [selectedAgent, setSelectedAgent] = useState(() => firstAgentId(agents, agentId));
  const [caseId, setCaseId] = useState(
    () =>
      cases.find((row) => row.agentId === selectedAgent && row.id === initialCase)?.id ??
      cases.find((row) => row.agentId === selectedAgent)?.id ??
      '',
  );
  const initialVersions = versionsFor(versions, firstAgentId(agents, agentId));
  const [leftId, setLeftId] = useState(() => initialVersion(initialVersions, initialLeft, 1));
  const [rightId, setRightId] = useState(() => initialVersion(initialVersions, initialRight, 0));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const agentCases = cases.filter((row) => row.agentId === selectedAgent);
  const selectedCase = agentCases.find((row) => row.id === caseId) ?? agentCases.at(0);
  const currentVersions = versionsFor(versions, selectedAgent);

  const blocker = comparisonBlocker(
    agents.length,
    agentCases.length,
    currentVersions.length,
    leftId,
    rightId,
  );

  return (
    <div className="evaluations-workbench">
      <div className="library-page-heading">
        <div>
          <h1>Evaluations</h1>
          <p className="muted">
            Save agent runs or inbound messages as cases, then replay the same input against two
            configuration versions. Replay never dispatches external writes.
          </p>
        </div>
      </div>

      <section className="evaluation-compare-panel" aria-labelledby="start-comparison-heading">
        <div className="editor-section-heading">
          <h2 id="start-comparison-heading">Compare two configurations</h2>
          <p className="muted">
            Pick a saved case and two versions. Results stay available to reopen.
          </p>
        </div>
        {agents.length === 0 && (
          <p className="muted">Create an agent before starting comparisons.</p>
        )}
        {agents.length > 0 && (
          <form
            className="evaluation-compare-form"
            action={(data) => {
              startTransition(async () => {
                setError(null);
                const result = await startComparison(data);
                if ('error' in result && result.error) {
                  setError(result.error);
                  return;
                }
                if ('comparisonId' in result) {
                  router.push(`/evaluations/${result.comparisonId}`);
                }
              });
            }}
          >
            <FieldGroup className="evaluation-compare-fields">
              <Field>
                <FieldLabel htmlFor={`${formId}-agent`}>Agent</FieldLabel>
                <input type="hidden" name="agentId" value={selectedAgent} />
                <Select
                  value={selectedAgent}
                  onValueChange={(next) => {
                    if (agentId) router.push('/evaluations?agent=' + next);
                    setSelectedAgent(next);
                    const nextCase = cases.find((row) => row.agentId === next);
                    setCaseId(nextCase?.id ?? '');
                    const nextVersions = versionsFor(versions, next);
                    setLeftId(nextVersions.at(1)?.id ?? nextVersions.at(0)?.id ?? '');
                    setRightId(nextVersions.at(0)?.id ?? '');
                  }}
                >
                  <SelectTrigger id={`${formId}-agent`} className="w-full" aria-label="Agent">
                    <SelectValue placeholder="Choose an agent" />
                  </SelectTrigger>
                  <SelectContent>
                    {agents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        <span>{agent.name}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-case`}>Case</FieldLabel>
                <input type="hidden" name="caseId" value={selectedCase ? selectedCase.id : ''} />
                <Select
                  value={selectedCase ? selectedCase.id : undefined}
                  onValueChange={setCaseId}
                >
                  <SelectTrigger id={`${formId}-case`} className="w-full" aria-label="Case">
                    <SelectValue placeholder="No saved cases" />
                  </SelectTrigger>
                  <SelectContent>
                    {agentCases.map((row) => (
                      <SelectItem key={row.id} value={row.id}>
                        {row.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-left`}>Configuration A</FieldLabel>
                <input type="hidden" name="leftTag" value={leftId.split(':')[1] ?? ''} />
                <input type="hidden" name="leftConfigurationId" value={leftId.split(':')[0]} />
                <VersionPicker
                  id={`${formId}-left`}
                  label="Configuration A"
                  value={leftId}
                  versions={currentVersions}
                  onChange={setLeftId}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-right`}>Configuration B</FieldLabel>
                <input type="hidden" name="rightTag" value={rightId.split(':')[1] ?? ''} />
                <input type="hidden" name="rightConfigurationId" value={rightId.split(':')[0]} />
                <VersionPicker
                  id={`${formId}-right`}
                  label="Configuration B"
                  value={rightId}
                  versions={currentVersions}
                  onChange={setRightId}
                />
              </Field>
            </FieldGroup>
            {error && <FieldError>{error}</FieldError>}
            <div className="workspace-form-footer">
              <SubmitButton disabled={pending || blocker !== null} pendingLabel="Queuing…">
                {pending ? 'Queuing…' : 'Start comparison'}
              </SubmitButton>
              {blocker && <FieldDescription>{blocker}</FieldDescription>}
            </div>
          </form>
        )}
        {selectedCase && (
          <details className="evaluation-input evaluation-case-preview">
            <summary>Preview case input</summary>
            <p className="preserve-text">{selectedCase.input}</p>
          </details>
        )}
      </section>

      <EvaluationLists cases={cases} comparisons={comparisons} />
    </div>
  );
}
