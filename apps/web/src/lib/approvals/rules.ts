export const approvalReviewLimit = 50;

/** Merge agent and global approval tool lists (order-stable unique). */
export function mergeApprovalTools(
  agentTools: string[] | null | undefined,
  globalTools: string[] | null | undefined,
) {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const tool of [...(agentTools ?? []), ...(globalTools ?? [])]) {
    if (!tool || seen.has(tool)) continue;
    seen.add(tool);
    merged.push(tool);
  }
  return merged;
}

/**
 * True when this write action requires administrator approval under configured
 * approvalTools, the spend threshold, or its adapter.
 */
export function actionNeedsApproval(input: {
  actionType: string;
  requiredByAdapter?: boolean;
  approvalTools: string[];
  approvalSpendCents: number | null;
  /** Day spend already recorded for the agent, in microdollars. */
  daySpendMicros: bigint;
}): boolean {
  if (input.requiredByAdapter) return true;
  if (input.approvalTools.includes(input.actionType)) return true;
  if (input.actionType === 'x.follow' && input.approvalTools.includes('follow')) return true;
  if (
    input.approvalSpendCents !== null &&
    input.daySpendMicros >= BigInt(input.approvalSpendCents) * BigInt(10_000)
  ) {
    return true;
  }
  return false;
}
