'use client';

import { useState } from 'react';

import { saveAgentBudgets } from '@/actions/lifecycle';
import { WorkspaceForm } from '@/app/workspace-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
        ? `Counted ${formatSpendDollars(usage.day.spendMicros)} today · no cap`
        : `Counted ${formatSpendDollars(usage.day.spendMicros)} / ${formatCapDollars(budgets.dailySpendCents)} today`;
    case 'monthlySpendCents':
      return budgets.monthlySpendCents === null
        ? `Counted ${formatSpendDollars(usage.month.spendMicros)} this month · no cap`
        : `Counted ${formatSpendDollars(usage.month.spendMicros)} / ${formatCapDollars(budgets.monthlySpendCents)} this month`;
    case 'dailyRequests':
      return `Used ${usage.day.requests} / ${budgets.dailyRequests} today`;
    case 'monthlyRequests':
      return `Used ${usage.month.requests} / ${budgets.monthlyRequests} this month`;
    case 'dailyOutboundActions':
      return `Used ${usage.day.outboundActions} / ${budgets.dailyOutboundActions} today`;
    case 'monthlyOutboundActions':
      return `Used ${usage.month.outboundActions} / ${budgets.monthlyOutboundActions} this month`;
    case 'dailyXReads':
      return `Used ${usage.day.xReads} / ${budgets.dailyXReads} today`;
    case 'maxConcurrentRuns':
      return `Active now ${usage.activeRuns} / ${budgets.maxConcurrentRuns}`;
    default:
      return null;
  }
}

const groups = [
  {
    id: 'spend',
    title: 'Spend caps',
    description:
      'Totals include reported model costs and reservations for calls awaiting a confirmed cost. Budget periods use UTC.',
    keys: ['dailySpendCents', 'monthlySpendCents'] as const,
  },
  {
    id: 'requests',
    title: 'Model calls',
    description: 'Set how many times the agent can call its evaluator and main models.',
    keys: ['dailyRequests', 'monthlyRequests'] as const,
  },
  {
    id: 'outbound',
    title: 'Outbound actions',
    description: 'Limit actions the agent can take outside Orbit, such as sending a reply.',
    keys: ['dailyOutboundActions', 'monthlyOutboundActions'] as const,
  },
  {
    id: 'x-reads',
    title: 'X discovery reads',
    description:
      'X bills every post, author and media item it returns. Discovery stops searching for the rest of the UTC day at this cap.',
    keys: ['dailyXReads'] as const,
  },
  {
    id: 'run',
    title: 'Run limits',
    description:
      'Queued runs and runs waiting for approval count towards the simultaneous run limit.',
    keys: ['maxConcurrentRuns', 'maxToolStepsPerRun', 'runDeadlineSeconds'] as const,
  },
] as const;

const fieldMeta: Record<
  (typeof budgetFields)[number]['key'],
  { shortLabel: string; suffix?: string; min: number }
> = {
  dailySpendCents: { shortLabel: 'Daily spend', suffix: '$', min: 0 },
  monthlySpendCents: { shortLabel: 'Monthly spend', suffix: '$', min: 0 },
  dailyRequests: { shortLabel: 'Daily requests', min: 0 },
  monthlyRequests: { shortLabel: 'Monthly requests', min: 0 },
  dailyOutboundActions: { shortLabel: 'Daily outbound', min: 0 },
  monthlyOutboundActions: { shortLabel: 'Monthly outbound', min: 0 },
  maxConcurrentRuns: { shortLabel: 'Simultaneous runs', min: 1 },
  maxToolStepsPerRun: { shortLabel: 'Tool steps per run', min: 1 },
  runDeadlineSeconds: { shortLabel: 'Time per run', suffix: 'sec', min: 30 },
  dailyXReads: { shortLabel: 'Daily X reads', min: 0 },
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
          <Label htmlFor={`${inputId}-unlimited`}>No cap</Label>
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

function BudgetFieldControl({
  fieldKey,
  budgets,
  usage,
}: {
  fieldKey: (typeof budgetFields)[number]['key'];
  budgets: AgentBudgets;
  usage: BudgetUsageView;
}) {
  if (fieldKey === 'dailySpendCents' || fieldKey === 'monthlySpendCents') {
    return <SpendCapField fieldKey={fieldKey} budgets={budgets} usage={usage} />;
  }
  return <QuotaField fieldKey={fieldKey} budgets={budgets} usage={usage} />;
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
        <h2>Budgets</h2>
        <p className="muted">
          Spend caps are independent and need verified OpenRouter pricing. Model call limits always
          apply.
        </p>
      </div>
      <WorkspaceForm
        action={saveAgentBudgets}
        label="Save budgets"
        saveState
        saveHint="These limits apply to this agent."
      >
        <input type="hidden" name="agentId" value={agentId} />
        <div className="budget-groups">
          {groups.map((group) => (
            <Card key={group.id} className="budget-card shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">{group.title}</CardTitle>
                <CardDescription>{group.description}</CardDescription>
              </CardHeader>
              <CardContent className="budget-card-grid">
                {group.keys.map((key) => (
                  <BudgetFieldControl key={key} fieldKey={key} budgets={budgets} usage={usage} />
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      </WorkspaceForm>
    </section>
  );
}
