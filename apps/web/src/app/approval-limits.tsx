import Link from 'next/link';

import { saveApprovalTools } from '@/actions/policy';
import { approvalLimitFields, approvalValues } from '@/app/approval-values';
import { EditRow } from '@/components/edit-row';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import type { ApprovalSettings } from '@/lib/schema';

const hours = (count: number) =>
  count % 24 ? `${count} hours` : count === 24 ? '1 day' : `${count / 24} days`;

/** From which amount on it must ask, and how long a request may wait for an answer. */
export function ApprovalLimits({
  agentId,
  version,
  settings,
}: {
  agentId: string;
  version: number;
  settings: ApprovalSettings;
}) {
  const { approvalSpendCents: cents, approvalExpiresAfterHours: expiry } = settings;
  const [spend, wait] = approvalLimitFields;
  return (
    <EditRow
      id="approvals"
      label="Approval rules"
      value={[
        cents === null
          ? 'No amount after which it must ask'
          : `Asks about everything after spending $${cents / 100} in a day`,
        expiry === null ? 'requests wait until you answer' : `requests end after ${hours(expiry)}`,
      ].join(', ')}
      action={saveApprovalTools}
      values={approvalValues(agentId, version, settings)}
      owns={approvalLimitFields}
    >
      <Field>
        <FieldLabel htmlFor={spend}>
          Ask about everything after it spent, in dollars a day
        </FieldLabel>
        <Input
          id={spend}
          name={spend}
          type="number"
          inputMode="decimal"
          min={0.01}
          max={1_000_000}
          step={0.01}
          placeholder="No amount"
          defaultValue={cents === null ? '' : cents / 100}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={wait}>Say no for me after, in hours</FieldLabel>
        <Input
          id={wait}
          name={wait}
          type="number"
          inputMode="numeric"
          min={1}
          max={720}
          placeholder="Wait until I answer"
          defaultValue={expiry ?? ''}
        />
        <FieldDescription>
          What it asks about is under{' '}
          <Link className="text-action" href={agentLinks.abilities(agentId, 'approvals')}>
            Abilities
          </Link>
        </FieldDescription>
      </Field>
    </EditRow>
  );
}
