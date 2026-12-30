import { configurationDiff, type FieldChange } from '@/lib/configuration-diff';
import { type AgentConfig, configSchema } from '@/lib/runtime/config';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { ApprovalSettings } from '@/lib/schema';

interface Snapshot {
  config: AgentConfig;
  approvalSettings: ApprovalSettings | null;
}

/** Everything a version decides, by the part an administrator knows it under. */
function parts({ config: stored, approvalSettings }: Snapshot) {
  const config = configSchema.parse(stored);
  return {
    Name: config.name,
    Role: config.role,
    'Time zone': config.timeZone ?? 'UTC',
    Mission: config.mission,
    'How it works': config.instructions,
    Voice: config.personality,
    'Who to answer': config.engagementCriteria,
    'AI model': config.models,
    Abilities: config.routines ?? {},
    'Sending limits': config.limits ?? {},
    'Searches on X': { searches: configuredXQueries(config), paused: config.xDiscoveryPaused },
    // An early version did not record its approval rules, so nothing can be said about them.
    'Approval rules': approvalSettings,
  };
}

/** What differs between two versions, part by part. */
export function configurationChanges(before: Snapshot, after: Snapshot) {
  const left = parts(before);
  const right = parts(after);
  return (Object.keys(left) as (keyof typeof left)[]).flatMap((part) => {
    if (part === 'Approval rules' && (!left[part] || !right[part])) return [];
    const changes: FieldChange[] = configurationDiff(left[part], right[part]);
    return changes.length ? [{ part, changes }] : [];
  });
}

export const changedParts = (before: Snapshot, after: Snapshot) =>
  configurationChanges(before, after).map(({ part }) => part);
