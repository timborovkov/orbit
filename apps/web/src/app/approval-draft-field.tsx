import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { X_POST_ACTION, xPostLimit, xPostWeight } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION, xReplyDraftLength } from '@/lib/runtime/x/reply-input';

export function ApprovalDraftField({
  id,
  actionType,
  draft,
  readOnly,
  onChange,
}: {
  id: string;
  actionType: string;
  draft: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  const isPost = actionType === X_POST_ACTION;
  const lengthId = id + '-length';
  return (
    <Field>
      <FieldLabel htmlFor={id}>Draft</FieldLabel>
      <Textarea
        id={id}
        rows={3}
        value={draft}
        readOnly={readOnly}
        maxLength={actionType === X_REPLY_ACTION ? xReplyDraftLength : 8000}
        aria-describedby={isPost ? lengthId : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {isPost && (
        <p id={lengthId} className="muted">
          {xPostWeight(draft)} / {xPostLimit} weighted characters
        </p>
      )}
    </Field>
  );
}
