import type { ReactNode } from 'react';

import { Loader, Play, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { XSearchQuery } from '@/lib/runtime/x/search-query';

const postTypes = [
  ['both', 'Both'],
  ['original', 'Original posts'],
  ['reply', 'Replies'],
] as const;

export function DiscoveryQueryEditor({
  id,
  index,
  row,
  update,
  remove,
  test,
  testing,
  pending,
  children,
}: {
  id: string;
  index: number;
  row: XSearchQuery;
  update: (change: Partial<XSearchQuery>) => void;
  remove?: () => void;
  test?: (form: HTMLFormElement | null) => void;
  testing: boolean;
  pending: boolean;
  children: ReactNode;
}) {
  return (
    <div className="discovery-query-card" role="group" aria-label={`Search query ${index + 1}`}>
      <div className="discovery-query-editor">
        <div className="discovery-query-title">
          <FieldLabel htmlFor={`${id}-text`}>Search query {index + 1}</FieldLabel>
          {remove && (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove query ${index + 1}`}
              onClick={remove}
            >
              <Trash2 size={15} aria-hidden="true" />
            </Button>
          )}
        </div>
        <Input
          id={`${id}-text`}
          value={row.query}
          maxLength={512}
          placeholder='e.g. (coffee OR "cold brew") place_country:FI'
          onChange={(event) => update({ query: event.target.value })}
        />
        <div className="discovery-query-options">
          <fieldset className="discovery-types">
            <legend>Post type</legend>
            <div className="discovery-segments">
              {postTypes.map(([value, label]) => (
                <label key={value}>
                  <input
                    className="sr-only"
                    type="radio"
                    name={`${id}-type`}
                    value={value}
                    checked={row.postType === value}
                    onChange={() => update({ postType: value })}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <Field className="discovery-query-age">
            <FieldLabel htmlFor={`${id}-age`}>Max age (hours)</FieldLabel>
            <Input
              id={`${id}-age`}
              type="number"
              min={0.25}
              max={168}
              step="any"
              placeholder="Agent default"
              value={row.maxAgeHours ?? ''}
              onChange={(event) =>
                update({ maxAgeHours: event.target.value ? Number(event.target.value) : undefined })
              }
            />
          </Field>
          {test && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending || !row.query.trim()}
              onClick={(event) => test(event.currentTarget.form)}
            >
              {testing ? (
                <Loader size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Play size={14} aria-hidden="true" />
              )}
              {testing ? 'Testing…' : 'Test query'}
            </Button>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
