import { DecisionCard } from '@/components/decision-card';
import type { ApprovalItem } from '@/lib/server/approval-queries';

/** Requests to decide right here. */
export function DecisionList({
  items,
  globalPaused,
}: {
  items: ApprovalItem[];
  globalPaused: boolean;
}) {
  return (
    <ul
      className="decision-list"
      role="list"
      aria-label="Requests waiting for you"
      data-decisions
      tabIndex={-1}
    >
      {items.map((item) => (
        <li key={item.id}>
          <DecisionCard item={item} globalPaused={globalPaused} />
        </li>
      ))}
    </ul>
  );
}
