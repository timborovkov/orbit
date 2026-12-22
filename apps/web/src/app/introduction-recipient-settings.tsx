import Link from 'next/link';

import { saveIntroductionRecipient } from '@/actions/introductions';
import { WorkspaceSelect } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';

export function IntroductionRecipientSettings({
  agentId,
  settings,
}: {
  agentId: string;
  settings: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
}) {
  const { selected, options } = settings;
  return (
    <section className="space-y-4" aria-labelledby="introduction-recipient-heading">
      <div className="space-y-1">
        <h3 id="introduction-recipient-heading">Who it introduces people to</h3>
        <p className="muted">
          Pick someone on your side. The agent then suggests introductions to them.
        </p>
        {selected && (
          <div className="wrap-break-word">
            <a className="underline" href={`/people/${selected.personId}#person-identities`}>
              {selected.name ?? 'Assigned person'}
            </a>
            <p>{selected.address}</p>
            {!selected.valid && (
              <p className="form-error">
                The selected email confirmation changed. Confirm the address in People and select it
                again.
              </p>
            )}
          </div>
        )}
      </div>
      {options.length ? (
        <WorkspaceForm
          key={selected?.value ?? 'unassigned'}
          action={saveIntroductionRecipient}
          label={selected ? 'Save recipient change' : 'Assign recipient'}
        >
          <input type="hidden" name="agentId" value={agentId} />
          <WorkspaceSelect
            id="introduction-recipient"
            name="recipient"
            label="Person and confirmed email"
            initialValue={selected?.value ?? ''}
            options={options}
          />
        </WorkspaceForm>
      ) : (
        <p>
          Add an internal contact with a confirmed email in{' '}
          <Link className="underline" href="/people">
            People
          </Link>
          .
        </p>
      )}
      {selected && (
        <WorkspaceForm
          action={saveIntroductionRecipient}
          variant="destructive"
          label="Remove recipient"
        >
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="recipient" value="remove" />
        </WorkspaceForm>
      )}
    </section>
  );
}
