'use client';

import { useState } from 'react';

import { ListFilter, Plus, X } from 'lucide-react';

import { saveToolExceptions } from '@/actions/tool-access';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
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
        <div className="rounded-lg border bg-muted/20 p-4 space-y-4">
          <label className="grid gap-1 text-sm">
            Tool
            <select
              className="w-full rounded-md border bg-background p-2"
              aria-label="Tool"
              value={tool}
              onChange={(e) => setTool(e.target.value)}
            >
              {tools.map((id) => (
                <option key={id} value={id}>
                  {labels[id] ?? id}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm">
              Flow
              <select
                aria-label="Flow"
                value={flow ?? ''}
                onChange={(e) => setFlow((e.target.value as typeof flow) || undefined)}
              >
                <option value="">All flows</option>
                {Object.entries(flowLabels).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Channel
              <select
                aria-label="Channel"
                value={channel ?? ''}
                onChange={(e) => setChannel((e.target.value as typeof channel) || undefined)}
              >
                <option value="">All channels</option>
                {Object.entries(channelLabels).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              Stage
              <select
                aria-label="Stage"
                value={stage ?? ''}
                onChange={(e) => setStage((e.target.value as typeof stage) || undefined)}
              >
                <option value="">All stages</option>
                {Object.entries(stageLabels).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span aria-live="polite" className="text-sm">
              {match
                ? 'Excluded · ' + describeException(match)
                : rules.some((r) => r.tool === tool)
                  ? 'Available outside the exceptions below'
                  : 'Available in every context'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!tool || !(flow || stage || channel) || Boolean(match)}
              onClick={() => onChange([...rules, candidate])}
            >
              <Plus />
              Add exception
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
                aria-label={'Remove ' + rule.tool + ' exception in ' + describeException(rule)}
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
        <h2>
          <ListFilter className="inline size-4" /> Tool availability
        </h2>
        <p className="muted">
          Granted tools are available in every flow. Add an exception to restrict a tool wherever
          the selected conditions match.
        </p>
      </div>
      <WorkspaceForm action={saveToolExceptions} label="Save exceptions" saveState>
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="revision" value={revision} />
        <input type="hidden" name="exceptions" value={JSON.stringify(rules)} />
        <ExceptionEditor labels={labels} rules={rules} tools={tools} onChange={setRules} />
      </WorkspaceForm>
    </section>
  );
}
