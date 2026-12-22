'use client';

import { useId, useState } from 'react';

import type { McpDiscoveredTool } from '@/actions/mcp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toolWords } from '@/lib/library-display';
import type { McpAllowedTool } from '@/lib/mcp-allowlist';

/**
 * What a server can do, one switch for each tool. Only the administrator says that a tool changes
 * nothing, because agents run it without asking anyone.
 */
export function McpTools({
  tools,
  offered,
  onChange,
}: {
  tools: McpAllowedTool[];
  /** What the server offers now, or null while that is not known. */
  offered: McpDiscoveredTool[] | null;
  onChange: (tools: McpAllowedTool[]) => void;
}) {
  const heading = useId();
  const allowed = new Map(tools.map((tool) => [tool.name, tool]));
  const current = new Map(offered?.map((tool) => [tool.name, tool]));
  const names = [...new Set([...tools, ...(offered ?? [])].map(({ name }) => name))].toSorted();

  function change(name: string, next: Partial<McpAllowedTool>) {
    const fingerprint = current.get(name)?.fingerprint;
    const tool = allowed.get(name) ?? {
      name,
      readOnly: false,
      ...(fingerprint && { fingerprint }),
    };
    onChange([...tools.filter((other) => other.name !== name), { ...tool, ...next }]);
  }

  return (
    <section aria-labelledby={heading} className="connection-tools">
      <h3 id={heading}>Tools</h3>
      <p className="muted">
        Agents use a tool that is on without asking. Switch it on only if it changes nothing outside
        Orbit.
      </p>
      {names.length > 0 && (
        <ul role="list" className="group-surface">
          {names.map((name) => {
            const tool = allowed.get(name);
            const now = current.get(name);
            const changed = Boolean(
              tool?.fingerprint && now && now.fingerprint !== tool.fingerprint,
            );
            return (
              <li key={name}>
                <ToolLine
                  name={name}
                  description={now?.description}
                  gone={offered !== null && !now}
                  on={tool?.readOnly ?? false}
                  onSwitch={(readOnly) => {
                    change(name, { readOnly });
                  }}
                  onRemove={() => {
                    onChange(tools.filter((other) => other.name !== name));
                  }}
                />
                {changed && now && (
                  <div role="alert" className="connection-changed">
                    <p>
                      This tool changed since you switched it on. Agents cannot use it until you
                      accept what it says now and save.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Accept the change to ${name}`}
                      onClick={() => {
                        change(name, { fingerprint: now.fingerprint });
                      }}
                    >
                      Accept
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <AddByName
        onAdd={(name) => {
          if (!allowed.has(name)) change(name, {});
        }}
      />
    </section>
  );
}

function ToolLine({
  name,
  description,
  gone,
  on,
  onSwitch,
  onRemove,
}: {
  name: string;
  description?: string;
  gone: boolean;
  on: boolean;
  onSwitch: (on: boolean) => void;
  onRemove: () => void;
}) {
  const id = useId();
  return (
    <div className="connection-tool">
      <label htmlFor={id}>
        <span className="list-row-title" title={name}>
          {toolWords(name)}
        </span>
        <span className="muted">
          {gone ? 'The server does not offer it any more.' : description}
        </span>
      </label>
      {gone && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-label={`Remove ${toolWords(name)}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      )}
      <Switch id={id} checked={on} onCheckedChange={onSwitch} />
    </div>
  );
}

/** For a server that does not list its tools. */
function AddByName({ onAdd }: { onAdd: (name: string) => void }) {
  const [name, setName] = useState('');
  function add() {
    if (!name.trim()) return;
    onAdd(name.trim());
    setName('');
  }
  return (
    <details>
      <summary>A tool is missing</summary>
      <div className="connection-add">
        <Input
          aria-label="Tool name"
          placeholder="search_docs"
          maxLength={120}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            add();
          }}
        />
        <Button type="button" variant="outline" disabled={!name.trim()} onClick={add}>
          Add
        </Button>
      </div>
    </details>
  );
}
