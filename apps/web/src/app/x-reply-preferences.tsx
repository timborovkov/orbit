import { approveXReplyPreference } from '@/actions/manual-x-reply-review';
import { WorkspaceForm } from '@/app/workspace-form';
import { Textarea } from '@/components/ui/textarea';
import type { getXReplyPreferences } from '@/lib/server/x-reply-preferences';

const feedbackLabels = {
  posted: 'Posted as drafted',
  edited: 'Edited and posted',
  conversation: 'Wrong conversation',
  wording: 'Poor wording',
};

export function XReplyPreferences({
  agentId,
  data,
}: {
  agentId: string;
  data: NonNullable<Awaited<ReturnType<typeof getXReplyPreferences>>>;
}) {
  return (
    <section
      className="access-card rounded-lg border p-4 space-y-2"
      aria-labelledby="x-reply-preferences"
    >
      <h3 id="x-reply-preferences">Standing preferences</h3>
      {data.proposals.map(({ kind, count, field, text }) => (
        <details className="evaluation-detail" key={kind}>
          <summary>
            {feedbackLabels[kind]} · {count} reviewed posts
          </summary>
          <WorkspaceForm
            action={approveXReplyPreference}
            label="Approve preference"
            variant="outline"
          >
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="kind" value={kind} />
            <label htmlFor={'preference-' + kind}>
              {field === 'engagementCriteria' ? 'Engagement criteria' : 'Instructions'}
            </label>
            <Textarea
              id={'preference-' + kind}
              name="text"
              defaultValue={text}
              rows={3}
              maxLength={1500}
              required
            />
            <fieldset className="space-y-1">
              <legend>Apply to selected agents</legend>
              {data.targets.map(({ id, name, version }) => (
                <label key={id} className="flex gap-2">
                  <input
                    type="checkbox"
                    name="targets"
                    value={id + ':' + version}
                    defaultChecked={id === agentId}
                  />
                  {name} · v{version}
                </label>
              ))}
            </fieldset>
            <p className="muted">Approval saves a configuration version for each selected agent.</p>
          </WorkspaceForm>
        </details>
      ))}
    </section>
  );
}
