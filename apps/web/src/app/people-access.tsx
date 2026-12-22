import Link from 'next/link';

import { saveIntroductionRecipient, savePeopleGrant } from '@/actions/introductions';
import { saveChannelGrant, saveConsent, saveConsentRequirements } from '@/actions/policy';
import { AbilityPlace } from '@/app/ability-place';
import { type AbilityChoice, AbilityRow } from '@/app/ability-row';
import { CheckField } from '@/app/routine-fields';
import { SaveButton } from '@/app/save-button';
import { WorkspaceField, WorkspaceSelect } from '@/app/workspace-field';
import { EditRow } from '@/components/edit-row';
import type { ConsentScope } from '@/lib/policy/scopes';
import { PEOPLE_INTRODUCE, PEOPLE_SEARCH } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import type { listConsents } from '@/lib/server/ability-queries';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import { toolPrice } from '@/lib/tool-prices';

const consentLabels: Record<ConsentScope, string> = {
  introduce: 'Introductions',
  escalate: 'Escalations',
  [X_REPLY_ACTION]: 'X replies',
};
const consentScopes = Object.keys(consentLabels) as ConsentScope[];
/** An X reply always needs the author's yes, so there is nothing to choose about it. */
const chosenScopes = consentScopes.filter((scope) => scope !== X_REPLY_ACTION);

/** Whom the agent may look up and bring together. */
export function PeoplePlace({
  agentId,
  consents,
  recipient,
  consentRequiredTools,
  enabledTools,
}: {
  agentId: string;
  consents: Awaited<ReturnType<typeof listConsents>>;
  recipient: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
  enabledTools: string[];
  consentRequiredTools: ConsentScope[];
}) {
  const granted = new Set(enabledTools);
  const required = new Set(consentRequiredTools);
  const unused =
    ![PEOPLE_SEARCH, PEOPLE_INTRODUCE, EMAIL_INTRODUCTION_ACTION].some((type) =>
      granted.has(type),
    ) &&
    !recipient.selected &&
    !consents.length;
  const grant = (type: string): AbilityChoice => ({
    value: String(granted.has(type)),
    options: [
      { value: 'false', label: 'Off' },
      { value: 'true', label: 'On' },
    ],
    name: 'enabled',
    values: [
      ['agentId', agentId],
      ['type', type],
    ],
    action: savePeopleGrant,
  });
  const asks = chosenScopes.filter((scope) => required.has(scope));
  return (
    <AbilityPlace
      id="people"
      title="People"
      unused={unused ? 'Look people up and introduce them to each other' : undefined}
      panels={['introductions']}
      action={
        <Link className="person-source-link" href="/people/introductions">
          Introductions
        </Link>
      }
    >
      <AbilityRow
        id={PEOPLE_SEARCH}
        title="Look people up"
        price={toolPrice(PEOPLE_SEARCH)}
        choice={grant(PEOPLE_SEARCH)}
      />
      <AbilityRow
        id={PEOPLE_INTRODUCE}
        title="Suggest introductions"
        price={toolPrice(PEOPLE_INTRODUCE)}
        line={granted.has(PEOPLE_INTRODUCE) ? 'Any two people it knows' : undefined}
        choice={grant(PEOPLE_INTRODUCE)}
      />
      <AbilityRow
        id="introductions"
        title="Introduce people by email"
        price={toolPrice(EMAIL_INTRODUCTION_ACTION)}
        line={granted.has(EMAIL_INTRODUCTION_ACTION) ? 'Once both people agreed' : undefined}
        choice={{
          value: granted.has(EMAIL_INTRODUCTION_ACTION) ? 'ask' : 'off',
          options: [
            { value: 'off', label: 'Off', values: [['enabled', 'false']] },
            { value: 'ask', label: 'Ask me first', values: [['enabled', 'true']] },
          ],
          name: 'choice',
          values: [
            ['agentId', agentId],
            ['type', EMAIL_INTRODUCTION_ACTION],
          ],
          action: saveChannelGrant,
        }}
      />
      <RecipientRow agentId={agentId} {...recipient} />
      <EditRow
        label="Get their consent first"
        value={
          asks.length
            ? `For ${asks.map((scope) => consentLabels[scope].toLowerCase()).join(' and ')}`
            : 'Never'
        }
        description="The agent does these only when everyone involved has said yes."
        values={[
          ['agentId', agentId],
          ...consentRequiredTools
            .filter((scope) => scope === X_REPLY_ACTION)
            .map((scope): [string, string] => ['tool', scope]),
        ]}
        action={saveConsentRequirements}
      >
        <div className="check-list">
          {chosenScopes.map((scope) => (
            <CheckField key={scope} name="tool" value={scope} checked={required.has(scope)}>
              {consentLabels[scope]}
            </CheckField>
          ))}
        </div>
      </EditRow>
      <ConsentRow agentId={agentId} consents={consents} />
    </AbilityPlace>
  );
}

function RecipientRow({
  agentId,
  selected,
  options,
}: { agentId: string } & Awaited<ReturnType<typeof getIntroductionRecipientSettings>>) {
  const label = 'Who it introduces people to';
  if (!options.length && !selected)
    return (
      <AbilityRow
        id="introduction-recipient"
        title={label}
        line={
          <>
            Add an internal contact with a confirmed email in{' '}
            <Link className="person-source-link" href="/people">
              People
            </Link>
          </>
        }
      />
    );
  return (
    <EditRow
      key={selected?.value ?? 'unassigned'}
      label={label}
      value={
        selected
          ? selected.valid
            ? `${selected.name ?? 'Assigned person'} · ${selected.address}`
            : 'Their email confirmation changed. Select them again'
          : 'Nobody chosen'
      }
      unset={!selected}
      problem={selected ? !selected.valid : false}
      description={
        selected ? (
          <>
            Now{' '}
            <Link
              className="person-source-link"
              href={`/people/${selected.personId}#person-identities`}
            >
              {selected.name ?? 'Assigned person'}
            </Link>
            , {selected.address}.
            {!selected.valid &&
              ' The selected email confirmation changed. Confirm the address in People and select it again.'}
          </>
        ) : (
          'Someone on your side. The agent then suggests introductions to them.'
        )
      }
      action={saveIntroductionRecipient}
      aside={
        selected && (
          <SaveButton
            action={saveIntroductionRecipient}
            label="Remove recipient"
            confirm="The agent stops suggesting introductions to them."
            values={[
              ['agentId', agentId],
              ['recipient', 'remove'],
            ]}
          />
        )
      }
    >
      <input type="hidden" name="agentId" value={agentId} />
      <WorkspaceSelect
        id="introduction-recipient"
        name="recipient"
        label="Person and confirmed email"
        initialValue={selected?.value ?? ''}
        options={options}
      />
    </EditRow>
  );
}

function ConsentRow({
  agentId,
  consents,
}: {
  agentId: string;
  consents: Awaited<ReturnType<typeof listConsents>>;
}) {
  return (
    <EditRow
      label="Who said yes or no"
      value={consents.length ? `${consents.length} recorded` : 'Nobody yet'}
      unset={!consents.length}
      action={saveConsent}
      saveLabel="Save answer"
      size="wide"
    >
      {consents.length > 0 && (
        <ul className="consent-records" aria-label="Recent consent records">
          {consents.map((record) => (
            <li key={JSON.stringify([record.recipient, record.scope])}>
              <strong>{record.recipient}</strong> · {consentLabels[record.scope]} ·{' '}
              {record.granted ? 'Yes' : 'No'}
              <p className="muted">{record.evidence}</p>
            </li>
          ))}
        </ul>
      )}
      <h3>Record someone’s answer</h3>
      <input type="hidden" name="agentId" value={agentId} />
      <WorkspaceField
        id="consent-recipient"
        name="recipient"
        label="Person"
        maxLength={120}
        required
        description="For someone on X, x: and their numeric user ID, such as x:12345."
      />
      <div className="field-pair">
        <WorkspaceSelect
          id="consent-scope"
          name="scope"
          label="What they answered about"
          initialValue="introduce"
          options={consentScopes.map((value) => ({ value, label: consentLabels[value] }))}
        />
        <WorkspaceSelect
          id="consent-outcome"
          name="outcome"
          label="Their answer"
          initialValue="grant"
          options={[
            { value: 'grant', label: 'Yes' },
            { value: 'revoke', label: 'No' },
          ]}
        />
      </div>
      <WorkspaceField
        id="consent-evidence"
        name="evidence"
        label="Where they said it"
        maxLength={1000}
        required
        description="A link or a short description, so you can check it later."
      />
    </EditRow>
  );
}
