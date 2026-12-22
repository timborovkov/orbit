import type { FormValues } from '@/lib/form-values';
import type { ApprovalSettings } from '@/lib/schema';

export const approvalLimitFields = ['approvalSpendDollars', 'approvalExpiresAfterHours'] as const;

/**
 * All approval settings as their action reads them. It saves them together, so the actions that
 * ask first, which Abilities changes, go back as they are.
 */
export function approvalValues(
  agentId: string,
  version: number,
  settings: ApprovalSettings,
): FormValues {
  const { approvalTools, approvalSpendCents, approvalExpiresAfterHours } = settings;
  return [
    ['agentId', agentId],
    ['configurationVersion', String(version)],
    ...approvalTools.map((tool): [string, string] => ['tool', tool]),
    ['approvalSpendDollars', approvalSpendCents === null ? '' : String(approvalSpendCents / 100)],
    ['approvalExpiresAfterHours', String(approvalExpiresAfterHours ?? '')],
  ];
}
