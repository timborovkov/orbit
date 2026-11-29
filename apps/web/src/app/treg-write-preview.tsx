import type { TregWriteReview } from '@/lib/treg';

export function TregWritePreview({ review }: { review: TregWriteReview }) {
  return (
    <div className="approvals-draft-block">
      <strong>{review.operation}</strong>
      <div className="wrap-break-word">
        {review.method} {review.path}
      </div>
      <pre
        className="approvals-preview whitespace-pre-wrap break-all"
        aria-label="Proposed Treg input"
      >
        {JSON.stringify(review.input, null, 2)}
      </pre>
    </div>
  );
}
