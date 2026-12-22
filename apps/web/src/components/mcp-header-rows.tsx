'use client';

import { Plus, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

export interface HeaderRow {
  id: string;
  key: string;
  value: string;
}

/** Headers for a server that wants more than one access key. */
export function McpHeaderRows({
  rows,
  onChange,
  stored,
  clear,
  onClear,
}: {
  rows: HeaderRow[];
  onChange: (rows: HeaderRow[]) => void;
  /** Whether a key or headers are saved. Their values never reach the browser. */
  stored: boolean;
  clear: boolean;
  onClear: (clear: boolean) => void;
}) {
  const update = (id: string, next: Partial<HeaderRow>) => {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...next } : row)));
  };
  return (
    <>
      {stored && (
        <Field orientation="horizontal" className="library-switch-row">
          <FieldLabel htmlFor="clear-stored-headers">Forget the saved key and headers</FieldLabel>
          <Switch id="clear-stored-headers" checked={clear} onCheckedChange={onClear} />
        </Field>
      )}
      {!clear && (
        <Field>
          <FieldLabel>Other headers</FieldLabel>
          <FieldDescription>
            {stored
              ? 'What you write here replaces everything saved.'
              : 'Only if the provider asks for them.'}
          </FieldDescription>
          <div className="kv-rows">
            {rows.map((row, index) => (
              <div className="kv-row" key={row.id}>
                <Input
                  aria-label={`Header ${index + 1} name`}
                  placeholder="X-Api-Key"
                  value={row.key}
                  onChange={(event) => {
                    update(row.id, { key: event.target.value });
                  }}
                />
                <Input
                  aria-label={`Header ${index + 1} value`}
                  type="password"
                  autoComplete="off"
                  value={row.value}
                  onChange={(event) => {
                    update(row.id, { value: event.target.value });
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove header ${index + 1}`}
                  onClick={() => {
                    onChange(rows.filter(({ id }) => id !== row.id));
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-fit"
              onClick={() => {
                onChange([...rows, { id: crypto.randomUUID(), key: '', value: '' }]);
              }}
            >
              <Plus size={14} aria-hidden="true" />
              Add header
            </Button>
          </div>
        </Field>
      )}
    </>
  );
}
