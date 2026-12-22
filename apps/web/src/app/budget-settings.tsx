'use client';

import { useState } from 'react';

import { saveAgentBudgets } from '@/actions/lifecycle';
import { WorkspaceForm } from '@/app/workspace-form';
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
import { cn } from '@/lib/utils';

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
    case 'maxConcurrentRuns':
      return `${usage.activeRuns} now, of ${budgets.maxConcurrentRuns}`;
    default:
      return null;
  }
}

const moreLimits = [
  {
    id: 'requests',
    title: 'Thinking',
    description: 'How often it may use its AI model.',
    keys: ['dailyRequests', 'monthlyRequests'],
  },
  {
    id: 'outbound',
    title: 'Sending',
    description: 'How many messages, posts and other actions may leave Orbit.',
    keys: ['dailyOutboundActions', 'monthlyOutboundActions'],
  },
  {
    id: 'x-reads',
    title: 'Reading X',
    description:
      'X charges for every post, profile and message it returns. The agent and its inbox stop reading X for the day at this number.',
    keys: ['dailyXReads'],
  },
  {
    id: 'run',
    title: 'Each piece of work',
    description: 'Stops one conversation or task from taking over. Work waiting for you counts.',
    keys: ['maxConcurrentRuns', 'maxToolStepsPerRun', 'runDeadlineSeconds'],
  },
] as const;

const fieldMeta: Record<
  (typeof budgetFields)[number]['key'],
  { shortLabel: string; suffix?: string; min: number }
> = {
  dailySpendCents: { shortLabel: 'Per day', suffix: '$', min: 0 },
  monthlySpendCents: { shortLabel: 'Per month', suffix: '$', min: 0 },
  dailyRequests: { shortLabel: 'AI calls per day', min: 0 },
  monthlyRequests: { shortLabel: 'AI calls per month', min: 0 },
  dailyOutboundActions: { shortLabel: 'Sent per day', min: 0 },
  monthlyOutboundActions: { shortLabel: 'Sent per month', min: 0 },
  maxConcurrentRuns: { shortLabel: 'At the same time', min: 1 },
  maxToolStepsPerRun: { shortLabel: 'Steps, at most', min: 1 },
  runDeadlineSeconds: { shortLabel: 'Seconds, at most', min: 30 },
  dailyXReads: { shortLabel: 'Items read per day', min: 0 },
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
    <Field className="budget-field gap-2">
      <div className="budget-field-heading">
        <FieldLabel htmlFor={inputId} className="budget-field-label">
          {meta.shortLabel}
        </FieldLabel>
        <div className="budget-unlimited gap-2">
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
      <div className={cn('budget-input-wrap', 'has-suffix')}>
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
          className="m-0"
        />
        <span className="budget-suffix">$</span>
      </div>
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
    <Field className="budget-field gap-2">
      <div className="budget-field-heading">
        <FieldLabel htmlFor={inputId} className="budget-field-label">
          {meta.shortLabel}
        </FieldLabel>
      </div>
      <div className={cn('budget-input-wrap', meta.suffix && 'has-suffix')}>
        <Input
          id={inputId}
          name={fieldKey}
          type="number"
          inputMode="numeric"
          min={meta.min}
          defaultValue={budgets[fieldKey]}
          required
          aria-describedby={usageId}
          className="m-0"
        />
        {meta.suffix ? <span className="budget-suffix">{meta.suffix}</span> : null}
      </div>
      <BudgetUsage id={usageId} text={used} />
    </Field>
  );
}

export function BudgetSettings({
  agentId,
  budgets,
  usage,
}: {
  agentId: string;
  budgets: AgentBudgets;
  usage: BudgetUsageView;
}) {
  return (
    <section id="budgets" className="access-workbench">
      <div className="editor-section-heading">
        <h2>Spending limits</h2>
        <p className="muted">
          At a limit the agent stops until the next day or month, counted in UTC. Costs that are not
          confirmed yet are included.
        </p>
      </div>
      <WorkspaceForm action={saveAgentBudgets} label="Save limits" saveState>
        <input type="hidden" name="agentId" value={agentId} />
        <div className="budget-spend">
          {(['dailySpendCents', 'monthlySpendCents'] as const).map((key) => (
            <SpendCapField key={key} fieldKey={key} budgets={budgets} usage={usage} />
          ))}
        </div>
        <details className="form-disclosure">
          <summary>More limits: AI calls, sending, X searches</summary>
          <div className="form-disclosure-body budget-groups">
            {moreLimits.map((group) => (
              <section key={group.id} aria-labelledby={`budget-${group.id}-title`}>
                <h3 id={`budget-${group.id}-title`}>{group.title}</h3>
                <p className="muted">{group.description}</p>
                <div className="budget-card-grid">
                  {group.keys.map((key) => (
                    <QuotaField key={key} fieldKey={key} budgets={budgets} usage={usage} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </details>
      </WorkspaceForm>
    </section>
  );
}
