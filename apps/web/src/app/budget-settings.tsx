'use client';

import { useState } from 'react';

import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  centsToDollarsInput,
  formatCapDollars,
  formatSpendDollars,
  spendFormFields,
} from '@/lib/budget-money';
import type { budgetFields } from '@/lib/budgets';
import { type AgentBudgets, budgetNoCapAriaLabel } from '@/lib/budgets';

export interface BudgetUsageView {
  day: { spendMicros: bigint; requests: number; outboundActions: number; xReads: number };
  month: { spendMicros: bigint; requests: number; outboundActions: number };
  activeRuns: number;
}

function usageLine(
  field: (typeof budgetFields)[number]['key'],
  budgets: AgentBudgets,
  usage: BudgetUsageView,
): string | null {
  switch (field) {
    case 'dailySpendCents':
      return budgets.dailySpendCents === null
        ? `${formatSpendDollars(usage.day.spendMicros)} spent today`
        : `${formatSpendDollars(usage.day.spendMicros)} spent of ${formatCapDollars(budgets.dailySpendCents)} today`;
    case 'monthlySpendCents':
      return budgets.monthlySpendCents === null
        ? `${formatSpendDollars(usage.month.spendMicros)} spent this month`
        : `${formatSpendDollars(usage.month.spendMicros)} spent of ${formatCapDollars(budgets.monthlySpendCents)} this month`;
    case 'dailyRequests':
      return `${usage.day.requests} used of ${budgets.dailyRequests} today`;
    case 'monthlyRequests':
      return `${usage.month.requests} used of ${budgets.monthlyRequests} this month`;
    case 'dailyOutboundActions':
      return `${usage.day.outboundActions} used of ${budgets.dailyOutboundActions} today`;
    case 'monthlyOutboundActions':
      return `${usage.month.outboundActions} used of ${budgets.monthlyOutboundActions} this month`;
    case 'dailyXReads':
      return `${usage.day.xReads} used of ${budgets.dailyXReads} today`;
    default:
      return null;
  }
}

const quotas = [
  'dailyRequests',
  'monthlyRequests',
  'dailyOutboundActions',
  'monthlyOutboundActions',
  'dailyXReads',
] as const;

const fieldMeta: Record<(typeof budgetFields)[number]['key'], { shortLabel: string; min: number }> =
  {
    dailySpendCents: { shortLabel: 'A day, in dollars', min: 0 },
    monthlySpendCents: { shortLabel: 'A month, in dollars', min: 0 },
    dailyRequests: { shortLabel: 'AI calls a day', min: 0 },
    monthlyRequests: { shortLabel: 'AI calls a month', min: 0 },
    dailyOutboundActions: { shortLabel: 'Sent or published a day', min: 0 },
    monthlyOutboundActions: { shortLabel: 'Sent or published a month', min: 0 },
    dailyXReads: { shortLabel: 'Posts and profiles read on X a day', min: 0 },
  };

function BudgetUsage({ id, text }: { id?: string; text: string | null }) {
  if (!text || !id) return null;
  return (
    <p id={id} className="budget-usage">
      {text}
    </p>
  );
}

function SpendCapField({
  fieldKey,
  budgets,
  usage,
}: {
  fieldKey: 'dailySpendCents' | 'monthlySpendCents';
  budgets: AgentBudgets;
  usage: BudgetUsageView;
}) {
  const meta = fieldMeta[fieldKey];
  const spendFields = spendFormFields[fieldKey];
  const [unlimited, setUnlimited] = useState(() => budgets[fieldKey] === null);
  const used = usageLine(fieldKey, budgets, usage);
  const inputId = `budget-${spendFields.dollars}`;
  const usageId = used ? `${inputId}-usage` : undefined;
  return (
    <Field className="budget-field">
      <div className="budget-field-heading">
        <FieldLabel htmlFor={inputId}>{meta.shortLabel}</FieldLabel>
        <div className="budget-unlimited">
          <Label htmlFor={`${inputId}-unlimited`}>No limit</Label>
          <Switch
            id={`${inputId}-unlimited`}
            checked={unlimited}
            onCheckedChange={setUnlimited}
            aria-label={budgetNoCapAriaLabel(fieldKey)}
          />
          {unlimited ? <input type="hidden" name={spendFields.unlimited} value="on" /> : null}
        </div>
      </div>
      <Input
        id={inputId}
        name={spendFields.dollars}
        type="number"
        inputMode="decimal"
        min={meta.min}
        step="0.01"
        defaultValue={centsToDollarsInput(budgets[fieldKey])}
        required={!unlimited}
        disabled={unlimited}
        aria-describedby={usageId}
      />
      <BudgetUsage id={usageId} text={used} />
    </Field>
  );
}

function QuotaField({
  fieldKey,
  budgets,
  usage,
}: {
  fieldKey: Exclude<(typeof budgetFields)[number]['key'], 'dailySpendCents' | 'monthlySpendCents'>;
  budgets: AgentBudgets;
  usage: BudgetUsageView;
}) {
  const meta = fieldMeta[fieldKey];
  const used = usageLine(fieldKey, budgets, usage);
  const inputId = `budget-${fieldKey}`;
  const usageId = used ? `${inputId}-usage` : undefined;
  return (
    <Field className="budget-field">
      <FieldLabel htmlFor={inputId}>{meta.shortLabel}</FieldLabel>
      <Input
        id={inputId}
        name={fieldKey}
        type="number"
        inputMode="numeric"
        min={meta.min}
        defaultValue={budgets[fieldKey]}
        required
        aria-describedby={usageId}
      />
      <BudgetUsage id={usageId} text={used} />
    </Field>
  );
}

/** Every limit there is, so saving never leaves one out. The rarer ones are folded away. */
export function BudgetFields({
  agentId,
  budgets,
  usage,
}: {
  agentId: string;
  budgets: AgentBudgets;
  usage: BudgetUsageView;
}) {
  return (
    <>
      <input type="hidden" name="agentId" value={agentId} />
      {(['dailySpendCents', 'monthlySpendCents'] as const).map((key) => (
        <SpendCapField key={key} fieldKey={key} budgets={budgets} usage={usage} />
      ))}
      <details className="form-disclosure">
        <summary>More options</summary>
        <div className="form-disclosure-body">
          {quotas.map((key) => (
            <QuotaField key={key} fieldKey={key} budgets={budgets} usage={usage} />
          ))}
        </div>
      </details>
    </>
  );
}
