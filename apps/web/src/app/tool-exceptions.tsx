'use client';

import { useState } from 'react';

import { Plus, X } from 'lucide-react';

import { saveToolExceptions } from '@/actions/tool-access';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { startingTools } from '@/lib/starting-tools';
import {
  channelLabels,
  describeException,
  exceptionKey,
  flowLabels,
  matchingException,
  stageLabels,
  type ToolException,
} from '@/lib/tool-access';

export function ExceptionEditor({
  tools,
  rules,
  onChange,
  labels = startingTools,
}: {
  labels?: Record<string, string>;
  tools: string[];
  rules: ToolException[];
  onChange: (rules: ToolException[]) => void;
}) {
  const hydrated = useHydrated();
  const [selection, setTool] = useState(tools[0] ?? '');
  const tool = tools.includes(selection) ? selection : (tools[0] ?? '');
  const [flow, setFlow] = useState<ToolException['flow']>();
  const [channel, setChannel] = useState<ToolException['channel']>();
  const [stage, setStage] = useState<ToolException['stage']>();
  const candidate = { tool, flow, channel, stage };
  const match = matchingException(rules, tool, candidate);
  return (
    <fieldset disabled={!hydrated} className="min-w-0 space-y-4">
      {tools.length > 0 && (
        <div className="grid gap-4 rounded-lg border bg-muted/20 p-4">
          <label className="grid gap-1 text-sm">
            Tool
            <ChoiceSelect
              aria-label="Tool"
              value={tool}
              onValueChange={setTool}
              options={tools.map((id) => ({ value: id, label: labels[id] ?? id }))}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm">
              While doing
              <ChoiceSelect
                aria-label="While doing"
                value={flow ?? ''}
                onValueChange={(value) => setFlow((value as typeof flow) || undefined)}
                options={[
                  { value: '', label: 'Anything' },
                  ...Object.entries(flowLabels).map(([id, name]) => ({ value: id, label: name })),
                ]}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Where
              <ChoiceSelect
                aria-label="Where"
                value={channel ?? ''}
                onValueChange={(value) => setChannel((value as typeof channel) || undefined)}
                options={[
                  { value: '', label: 'Everywhere' },
                  ...Object.entries(channelLabels).map(([id, name]) => ({
                    value: id,
                    label: name,
                  })),
                ]}
              />
            </label>
            <label className="grid gap-1 text-sm">
              When
              <ChoiceSelect
                aria-label="When"
                value={stage ?? ''}
                onValueChange={(value) => setStage((value as typeof stage) || undefined)}
                options={[
                  { value: '', label: 'Always' },
                  ...Object.entries(stageLabels).map(([id, name]) => ({ value: id, label: name })),
                ]}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span aria-live="polite" className="text-sm">
              {match
                ? 'Already blocked: ' + describeException(match)
                : rules.some((r) => r.tool === tool)
                  ? 'Available except where blocked below'
                  : 'Available everywhere'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!tool || !(flow || stage || channel) || Boolean(match)}
              onClick={() => onChange([...rules, candidate])}
            >
              <Plus />
              Block it there
            </Button>
          </div>
        </div>
      )}
      {rules.length > 0 && (
        <ul className="divide-y rounded-md border px-3">
          {rules.map((rule) => (
            <li className="flex items-center justify-between gap-3 py-2" key={exceptionKey(rule)}>
              <span className="min-w-0 break-words text-sm">
                <strong>{labels[rule.tool] ?? rule.tool}</strong>
                <br />
                {describeException(rule)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={
                  'Unblock ' + (labels[rule.tool] ?? rule.tool) + ' in ' + describeException(rule)
                }
                onClick={() =>
                  onChange(rules.filter((r) => exceptionKey(r) !== exceptionKey(rule)))
                }
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
export function ToolExceptions({
  agentId,
  revision,
  initial,
  tools,
  labels,
}: {
  labels?: Record<string, string>;
  agentId: string;
  revision: number;
  initial: ToolException[];
  tools: string[];
}) {
  const [rules, setRules] = useState(initial);
  return (
    <section className="access-workbench space-y-4">
      <div className="editor-section-heading">
        <h2>Blocked tools</h2>
        <p className="muted">
          The agent can use its tools in all its work. Block one here if it should stay out of some
          of it.
        </p>
      </div>
      <WorkspaceForm action={saveToolExceptions} label="Save blocked tools" saveState>
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="exceptions" value={JSON.stringify(rules)} />
        <ExceptionEditor labels={labels} rules={rules} tools={tools} onChange={setRules} />
      </WorkspaceForm>
    </section>
  );
}
