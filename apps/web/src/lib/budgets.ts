import { z } from 'zod';

/** Defaults from architecture §17. Amounts are USD cents unless noted. */
export const budgetDefaults = {
  dailySpendCents: 500,
  monthlySpendCents: 5000,
  dailyRequests: 10000,
  monthlyRequests: 30000,
  dailyOutboundActions: 50,
  monthlyOutboundActions: 1000,
  /** About $5–10 a day at X's per-post and per-profile prices. */
  dailyXReads: 1000,
} as const;

export const budgetsSchema = z.object({
  dailySpendCents: z.number().int().min(0).max(1_000_000).nullable(),
  monthlySpendCents: z.number().int().min(0).max(10_000_000).nullable(),
  dailyRequests: z.number().int().min(0).max(1_000_000),
  monthlyRequests: z.number().int().min(0).max(10_000_000),
  dailyOutboundActions: z.number().int().min(0).max(1_000_000),
  monthlyOutboundActions: z.number().int().min(0).max(10_000_000),
  dailyXReads: z.number().int().min(0).max(1_000_000),
});

export type AgentBudgets = z.infer<typeof budgetsSchema>;

/** Period-specific accessible name for spend-cap switches (visible text stays "No limit"). */
export function budgetNoCapAriaLabel(fieldKey: 'dailySpendCents' | 'monthlySpendCents'): string {
  return fieldKey === 'dailySpendCents' ? 'No limit for daily spend' : 'No limit for monthly spend';
}

export const budgetFields = [
  {
    key: 'dailySpendCents',
    label: 'Daily OpenRouter spend cap (USD)',
    hint: 'Combine actual costs and reserved calls per UTC day.',
  },
  {
    key: 'monthlySpendCents',
    label: 'Monthly OpenRouter spend cap (USD)',
    hint: 'Combine actual costs and reserved calls per UTC month.',
  },
  {
    key: 'dailyRequests',
    label: 'Daily request quota',
    hint: 'Maximum model and lookup calls per UTC day.',
  },
  {
    key: 'monthlyRequests',
    label: 'Monthly request quota',
    hint: 'Maximum model and lookup calls per UTC month.',
  },
  {
    key: 'dailyOutboundActions',
    label: 'Daily outbound-action cap',
    hint: 'Maximum policy-allowed external writes per UTC day.',
  },
  {
    key: 'monthlyOutboundActions',
    label: 'Monthly outbound-action cap',
    hint: 'Maximum policy-allowed external writes per UTC month.',
  },
  {
    key: 'dailyXReads',
    label: 'Daily X reads',
    hint: 'Posts, profiles, media and messages X returns per UTC day, for the agent and for Orbit’s own checks. X bills each one.',
  },
] as const satisfies readonly {
  key: keyof AgentBudgets;
  label: string;
  hint: string;
}[];

export function parseBudgets(value: unknown): AgentBudgets {
  return budgetsSchema.parse({ ...budgetDefaults, ...(value as object) });
}

export function hasSpendCap(budgets: AgentBudgets) {
  return budgets.dailySpendCents !== null || budgets.monthlySpendCents !== null;
}

export interface BudgetSnapshot {
  budgets: AgentBudgets;
  day: { spendMicros: bigint; requests: number; outboundActions: number };
  month: { spendMicros: bigint; requests: number; outboundActions: number };
}

export type BudgetViolation =
  | 'unknown-price'
  | 'daily-spend'
  | 'monthly-spend'
  | 'daily-spend-reservation'
  | 'monthly-spend-reservation'
  | 'daily-requests'
  | 'monthly-requests'
  | 'daily-outbound'
  | 'monthly-outbound';

export function checkRequestBudgets(
  snapshot: BudgetSnapshot,
  reserveMicros = BigInt(0),
  reserveRequests = 1,
  options?: {
    /**
     * When false, skip spend checks. Used for tools (`load_skill`, MCP) that add no
     * inference spend — the reservation for the model call may already fill the cap and is
     * still counted in spendMicros until settlement.
     */
    checkSpend?: boolean;
  },
): BudgetViolation | null {
  const { budgets, day, month } = snapshot;
  if (day.requests + reserveRequests > budgets.dailyRequests) return 'daily-requests';
  if (month.requests + reserveRequests > budgets.monthlyRequests) return 'monthly-requests';
  if (options?.checkSpend === false) return null;
  for (const [reached, reservation, used, cap] of [
    ['daily-spend', 'daily-spend-reservation', day.spendMicros, budgets.dailySpendCents],
    ['monthly-spend', 'monthly-spend-reservation', month.spendMicros, budgets.monthlySpendCents],
  ] as const) {
    if (cap === null) continue;
    const limit = BigInt(cap) * BigInt(10_000);
    if (used >= limit) return reached;
    if (used + reserveMicros > limit) return reservation;
  }
  return null;
}

export function checkOutboundBudgets(snapshot: BudgetSnapshot): BudgetViolation | null {
  const { budgets, day, month } = snapshot;
  if (day.outboundActions >= budgets.dailyOutboundActions) return 'daily-outbound';
  if (month.outboundActions >= budgets.monthlyOutboundActions) return 'monthly-outbound';
  return null;
}

export function budgetViolationMessage(violation: BudgetViolation): string {
  switch (violation) {
    case 'unknown-price':
      return 'OpenRouter pricing could not be verified for this model. Choose a priced model or turn off both spend caps.';
    case 'daily-spend':
      return 'Daily OpenRouter spend cap reached. Work was deferred.';
    case 'monthly-spend':
      return 'Monthly OpenRouter spend cap reached. Work was deferred.';
    case 'daily-spend-reservation':
      return 'Daily OpenRouter spend reservation could not fit under the cap. Work was deferred.';
    case 'monthly-spend-reservation':
      return 'Monthly OpenRouter spend reservation could not fit under the cap. Work was deferred.';
    case 'daily-requests':
      return 'Daily request quota reached. Work was deferred.';
    case 'monthly-requests':
      return 'Monthly request quota reached. Work was deferred.';
    case 'daily-outbound':
      return 'Daily outbound-action cap reached. Action denied.';
    case 'monthly-outbound':
      return 'Monthly outbound-action cap reached. Action denied.';
  }
}

/** Trusted internal budget/cancellation errors — never built from provider text. */
export class BudgetError extends Error {
  readonly kind: BudgetViolation | 'cancelled';

  constructor(kind: BudgetViolation | 'cancelled') {
    super(
      kind === 'cancelled'
        ? 'This work was stopped before it finished.'
        : budgetViolationMessage(kind),
    );
    this.name = 'BudgetError';
    this.kind = kind;
  }
}

export function isBudgetError(error: unknown): error is BudgetError {
  return error instanceof BudgetError;
}

const trustedBudgetMessages = new Set<string>([
  ...(
    [
      'unknown-price',
      'daily-spend',
      'monthly-spend',
      'daily-spend-reservation',
      'monthly-spend-reservation',
      'daily-requests',
      'monthly-requests',
      'daily-outbound',
      'monthly-outbound',
    ] as const satisfies readonly BudgetViolation[]
  ).map((kind) => budgetViolationMessage(kind)),
  new BudgetError('cancelled').message,
]);

/** Exact allowlist of messages we may surface from internal budget/cancel paths. */
export function isTrustedBudgetMessage(message: string): boolean {
  return trustedBudgetMessages.has(message);
}
