import type { TregWriteReview } from '@/lib/treg';

/** Nested input as one line for each value, so it reads without knowing JSON. */
function fields(value: unknown, name = ''): [name: string, value: string][] {
  if (value === null || value === undefined) return name ? [[name, 'Empty']] : [];
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return name ? [[name, 'Empty']] : [];
    return entries.flatMap(([key, item]) => fields(item, name ? `${name} › ${key}` : key));
  }
  return [[name || 'value', typeof value === 'string' ? value : JSON.stringify(value)]];
}

/** Everything a call to a connected service would send. */
export function TregWritePreview({ review }: { review: TregWriteReview }) {
  return (
    <div className="decision-call">
      <dl aria-label="What it would send">
        {fields(review.input).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <details className="form-disclosure">
        <summary>Exact request</summary>
        <div className="form-disclosure-body">
          <p className="wrap-anywhere">
            {review.method} {review.path}
          </p>
          <pre>{JSON.stringify(review.input, null, 2)}</pre>
        </div>
      </details>
    </div>
  );
}
