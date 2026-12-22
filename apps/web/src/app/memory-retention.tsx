import Link from 'next/link';

import { configureMemoryRetention } from '@/actions/memory';
import { EditRow } from '@/components/edit-row';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';

const kinds = [
  { field: 'factDays', label: 'Facts' },
  { field: 'noteDays', label: 'Notes' },
  { field: 'outcomeDays', label: 'How its work turned out' },
] as const;

export type MemoryRetention = Record<(typeof kinds)[number]['field'], number | null> & {
  intervalDays: 1 | 7;
};

/** How long the agent keeps what it learned. */
export function MemoryRetentionRow({
  agentId,
  retention,
}: {
  agentId: string;
  retention: MemoryRetention;
}) {
  const limited = kinds.flatMap(({ field, label }) =>
    retention[field] === null ? [] : [`${label.toLowerCase()} for ${retention[field]} days`],
  );
  return (
    <EditRow
      id="memory"
      label="Memory"
      title="How long it remembers"
      value={
        limited.length
          ? `Keeps ${limited.join(', ')}${limited.length < kinds.length ? ', the rest for good' : ''}`
          : 'Keeps what it learned until you remove it'
      }
      action={configureMemoryRetention}
    >
      <input type="hidden" name="agentId" value={agentId} />
      {kinds.map(({ field, label }) => (
        <Field key={field}>
          <FieldLabel htmlFor={`memory-${field}`}>{label}, in days</FieldLabel>
          <Input
            id={`memory-${field}`}
            name={field}
            type="number"
            min={1}
            max={3650}
            placeholder="For good"
            defaultValue={retention[field] ?? ''}
          />
        </Field>
      ))}
      <Link className="text-action" href={agentLinks.memory(agentId)}>
        See what it has learned
      </Link>
      <details className="form-disclosure">
        <summary>More options</summary>
        <div className="form-disclosure-body">
          <Field>
            <FieldLabel htmlFor="memory-interval">Clear out old memories</FieldLabel>
            <ChoiceSelect
              id="memory-interval"
              name="intervalDays"
              defaultValue={String(retention.intervalDays)}
              options={[
                { value: '1', label: 'Every day' },
                { value: '7', label: 'Every week' },
              ]}
            />
          </Field>
        </div>
      </details>
    </EditRow>
  );
}
