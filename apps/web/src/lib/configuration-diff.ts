import { diff } from 'node:util';

export interface FieldChange {
  field: string;
  before: string;
  after: string;
}
function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>;
}
function print(value: unknown) {
  return value === undefined
    ? '—'
    : typeof value === 'string'
      ? value
      : JSON.stringify(value, null, 2);
}
export function configurationDiff(before: unknown, after: unknown, field = ''): FieldChange[] {
  const left = record(before),
    right = record(after);
  if ((left || right) && (left || before === undefined) && (right || after === undefined)) {
    return [...new Set([...Object.keys(left ?? {}), ...Object.keys(right ?? {})])]
      .sort()
      .flatMap((key) =>
        configurationDiff(left?.[key], right?.[key], field ? field + '.' + key : key),
      );
  }
  if (field.endsWith('approvalTools') && Array.isArray(before) && Array.isArray(after)) {
    const oldSet = new Set(before),
      newSet = new Set(after);
    const removed = before.filter((v) => !newSet.has(v));
    const added = after.filter((v) => !oldSet.has(v));
    return removed.length || added.length
      ? [{ field, before: removed.join('\n'), after: added.join('\n') }]
      : [];
  }
  let a = print(before),
    b = print(after);
  if (a === b) return [];
  if (typeof before === 'string' && typeof after === 'string') {
    const edits = diff(after.split('\n'), before.split('\n'));
    a = edits
      .filter(([operation]) => operation === -1)
      .map(([, line]) => line)
      .join('\n');
    b = edits
      .filter(([operation]) => operation === 1)
      .map(([, line]) => line)
      .join('\n');
  }
  return [{ field, before: a, after: b }];
}
