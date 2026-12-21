/** Model calls reserved at a time. A short task needs one reservation; a long one tops up. */
const BROWSER_CALLS_PER_RESERVATION = 4;

type Settle = (billedMicros: number, actualProviderCalls?: number) => Promise<void>;

/**
 * Budget for one piece of browser work. Reserving the worst case for every step up front could
 * hold most of a small daily budget for a task that finishes in a few calls, so calls are reserved
 * a few at a time. Each reservation runs the agent's usual budget and lifecycle checks, so the
 * work stops at the next call once a cap is reached or the agent is paused.
 */
export function browserBudget(options: {
  /** Worst-case cost of one model call; undefined when the price is unknown. */
  perCallMicros: number | undefined;
  /** Reserves budget for this many calls, or throws BudgetError; returns its settlement. */
  reserve: (upperBoundMicros: number | undefined, providerCalls: number) => Promise<Settle>;
}) {
  const held: Settle[] = [];
  let reservedCalls = 0;
  let calls = 0;
  let spent = 0;
  return {
    /** Before each model call: makes sure it is covered by a reservation. */
    beforeCall: async () => {
      if (calls < reservedCalls) return;
      const count = BROWSER_CALLS_PER_RESERVATION;
      const upperBound =
        options.perCallMicros === undefined ? undefined : options.perCallMicros * count;
      held.push(await options.reserve(upperBound, count));
      reservedCalls += count;
    },
    /** After each model call, with its billed cost when the provider reported it. */
    afterCall: (costMicros: number | undefined) => {
      calls++;
      spent += costMicros ?? options.perCallMicros ?? 0;
    },
    /** Usage outside the call hooks, such as a rate-limited call. */
    add: (micros: number, extraCalls: number) => {
      spent += micros;
      calls += extraCalls;
    },
    /** Replaces every reservation with what was used: the first carries it, the rest go back. */
    settle: async () => {
      const [first, ...rest] = held;
      if (!first) return;
      await first(spent, Math.max(1, calls));
      await Promise.all(rest.map((settle) => settle(0, 0)));
    },
  };
}
