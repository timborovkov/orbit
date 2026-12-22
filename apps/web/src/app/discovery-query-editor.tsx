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

const kinds = { both: 'posts and replies', original: 'original posts', reply: 'replies' };

function narrowed({ postType, maxAgeHours }: XSearchQuery) {
  if (postType === 'both' && maxAgeHours === undefined) return 'Narrow it down';
  return `Only ${kinds[postType]}${maxAgeHours === undefined ? '' : ` from the last ${maxAgeHours} hours`}`;
}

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
    <div className="discovery-query-card" role="group" aria-label={`Search ${index + 1}`}>
      <div className="discovery-query-editor">
        <div className="discovery-query-title">
          <FieldLabel htmlFor={`${id}-text`}>Search {index + 1}</FieldLabel>
          {remove && (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Remove search ${index + 1}`}
              onClick={remove}
            >
              <Trash2 size={15} aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="discovery-query-line">
          <Input
            id={`${id}-text`}
            value={row.query}
            maxLength={512}
            placeholder="coffee shop recommendations"
            onChange={(event) => update({ query: event.target.value })}
          />
          {test && (
            <Button
              type="button"
              variant="outline"
              disabled={pending || !row.query.trim()}
              onClick={(event) => test(event.currentTarget.form)}
            >
              {testing ? (
                <Loader size={14} className="animate-spin" aria-hidden="true" />
              ) : (
                <Play size={14} aria-hidden="true" />
              )}
              {testing ? 'Searching…' : 'Try it'}
            </Button>
          )}
        </div>
        <details className="discovery-query-narrow">
          <summary>{narrowed(row)}</summary>
          <div className="discovery-query-options">
            <fieldset className="discovery-types">
              <legend>Kind of post</legend>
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
              <FieldLabel htmlFor={`${id}-age`}>Newer than (hours)</FieldLabel>
              <Input
                id={`${id}-age`}
                type="number"
                min={0.25}
                max={168}
                step="any"
                placeholder="Any"
                value={row.maxAgeHours ?? ''}
                onChange={(event) =>
                  update({
                    maxAgeHours: event.target.value ? Number(event.target.value) : undefined,
                  })
                }
              />
            </Field>
          </div>
        </details>
      </div>
      {children}
    </div>
  );
}
