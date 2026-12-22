'use client';

import { type RefObject, useEffect, useEffectEvent, useState, useTransition } from 'react';

import Link from 'next/link';

import { discoverMcpTools, type McpDiscoveredTool } from '@/actions/mcp';
import type { ConnectedTool } from '@/components/connected-tool-panel';
import { type HeaderRow, McpHeaderRows } from '@/components/mcp-header-rows';
import { McpTools } from '@/components/mcp-tools';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { agentLinks } from '@/lib/agent-links';
import type { McpAllowedTool } from '@/lib/mcp-allowlist';

export type FoundTools = Map<string, McpDiscoveredTool>;
type Transport = 'http' | 'sse';

/** What the server said when it was last asked. */
interface Health {
  tools: McpDiscoveredTool[];
  error?: string;
}

/** The headers to send: the simple key as a bearer token, then those written out. */
function headerRows(key: string, rows: HeaderRow[]) {
  const written = rows.flatMap(({ key: name, value }) =>
    name.trim() && value.trim() ? [{ key: name, value }] : [],
  );
  return key.trim()
    ? [{ key: 'Authorization', value: `Bearer ${key.trim()}` }, ...written]
    : written;
}

export function ConnectedToolFields({
  connection,
  found,
}: {
  connection?: ConnectedTool;
  /** Filled with what the server offers now. It is not something the administrator changed. */
  found: RefObject<FoundTools>;
}) {
  const [url, setUrl] = useState(connection?.url ?? '');
  const [transport, setTransport] = useState<Transport>(connection?.transport ?? 'http');
  const [key, setKey] = useState('');
  const [rows, setRows] = useState<HeaderRow[]>([]);
  const [clearHeaders, setClearHeaders] = useState(false);
  const [tools, setTools] = useState<McpAllowedTool[]>(connection?.tools ?? []);
  const [health, setHealth] = useState<Health>();
  const [checking, startCheck] = useTransition();
  const headers = clearHeaders ? [] : headerRows(key, rows);

  function check() {
    startCheck(async () => {
      try {
        const result = await discoverMcpTools({
          url,
          transport,
          connectionId: connection?.id,
          clearHeaders,
          headers,
        });
        const offered = 'error' in result ? [] : result.tools;
        found.current = new Map(offered.map((tool) => [tool.name, tool]));
        setHealth({ tools: offered, error: 'error' in result ? result.error : undefined });
      } catch {
        setHealth({ tools: [], error: 'Orbit did not answer. Check your connection.' });
      }
    });
  }
  // Opening a connection asks its server, so what is shown is true now.
  const ask = useEffectEvent(check);
  const saved = Boolean(connection);
  useEffect(() => {
    if (saved) ask();
  }, [saved]);

  return (
    <>
      {connection && <input type="hidden" name="connectionId" value={connection.id} />}
      <input type="hidden" name="transport" value={transport} />
      <input type="hidden" name="toolAllowlist" value={JSON.stringify(tools)} />
      <input type="hidden" name="headers" value={JSON.stringify(headers)} />
      {clearHeaders && <input type="hidden" name="clearHeaders" value="true" />}
      {!connection && (
        <>
          <NameField />
          <AddressField url={url} onChange={setUrl} />
          <KeyField value={key} onChange={setKey} />
        </>
      )}
      <div className="connection-health">
        <p role="status">
          <Answer health={health} checking={checking} />
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={checking || !url}
          onClick={check}
        >
          {checking ? 'Asking…' : saved || health ? 'Check again' : 'Find its tools'}
        </Button>
      </div>
      {(health !== undefined || tools.length > 0) && (
        <McpTools
          tools={tools}
          offered={health && !health.error ? health.tools : null}
          onChange={setTools}
        />
      )}
      {connection && connection.agents.length > 0 && (
        <p className="list-used-by">
          Used by{' '}
          {connection.agents.map(({ id, name }, index) => (
            <span key={id}>
              {index > 0 && ', '}
              <Link href={agentLinks.abilities(id, 'tools')}>{name}</Link>
            </span>
          ))}
        </p>
      )}
      <details>
        <summary>More options</summary>
        <div className="connection-more">
          {connection && (
            <>
              <NameField name={connection.name} />
              <AddressField url={url} onChange={setUrl} />
              {!clearHeaders && (
                <KeyField stored={connection.hasHeaders} value={key} onChange={setKey} />
              )}
            </>
          )}
          <Field>
            <FieldLabel htmlFor="connection-transport">How it is reached</FieldLabel>
            <Select
              value={transport}
              onValueChange={(value) => {
                setTransport(value as Transport);
              }}
            >
              <SelectTrigger id="connection-transport" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="http">HTTP</SelectItem>
                <SelectItem value="sse">SSE, for older servers</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <McpHeaderRows
            rows={rows}
            onChange={setRows}
            stored={Boolean(connection?.hasHeaders)}
            clear={clearHeaders}
            onClear={setClearHeaders}
          />
        </div>
      </details>
    </>
  );
}

function Answer({ health, checking }: { health?: Health; checking: boolean }) {
  if (checking) return 'Asking the server…';
  if (!health) return 'Its tools appear once the server answers.';
  if (health.error)
    return (
      <>
        <span className="state-label" data-tone="problem">
          Not working
        </span>{' '}
        {health.error}
      </>
    );
  return (
    <>
      <span className="state-label" data-tone="ok">
        Working
      </span>{' '}
      {health.tools.length === 1 ? 'It offers 1 tool.' : `It offers ${health.tools.length} tools.`}
    </>
  );
}

function NameField({ name }: { name?: string }) {
  return (
    <Field>
      <FieldLabel htmlFor="connection-name">Name</FieldLabel>
      <Input
        id="connection-name"
        name="name"
        required
        maxLength={80}
        pattern=".*[A-Za-z0-9].*"
        autoComplete="off"
        defaultValue={name}
        placeholder="Support desk"
      />
    </Field>
  );
}

function AddressField({ url, onChange }: { url: string; onChange: (url: string) => void }) {
  return (
    <Field>
      <FieldLabel htmlFor="connection-url">Address</FieldLabel>
      <Input
        id="connection-url"
        name="url"
        type="url"
        required
        maxLength={2000}
        value={url}
        placeholder="https://tools.example.com/mcp"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </Field>
  );
}

function KeyField({
  stored = false,
  value,
  onChange,
}: {
  stored?: boolean;
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <Field>
      <FieldLabel htmlFor="connection-key">
        {stored ? 'New access key' : 'Access key (optional)'}
      </FieldLabel>
      <Input
        id="connection-key"
        type="password"
        autoComplete="off"
        value={value}
        aria-describedby="connection-key-hint"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <FieldDescription id="connection-key-hint">
        {stored
          ? 'A key is saved. A new one replaces it. It is never shown again.'
          : 'Sent as a bearer token and never shown again.'}
      </FieldDescription>
    </Field>
  );
}
