import { z } from 'zod';

import { editorialPolicy } from '@/lib/runtime/x/editorial-policy';
import { followingSettings } from '@/lib/runtime/x/following/settings';

export const X_DISCOVERY_ROUTINE = 'x.discovery';
export const X_PUBLISH_ROUTINE = 'x.publication';
export const X_REPLY_ROUTINE = 'x.public-replies';
export const X_DM_ROUTINE = 'x_dm.inbox';
export const EMAIL_REPLY_ROUTINE = 'email.inbox';

export const routineSetting = z.object({
  following: followingSettings.optional(),
  enabled: z.boolean().optional(),
  monitorEngagement: z.boolean().optional(),
  inspectPublicMedia: z.boolean().optional(),
  editorialPolicy: editorialPolicy.optional(),
  publishingInstructions: z.string().trim().max(12000).optional(),
});
export const routineSettings = z.record(
  z.string().regex(/^[a-z][a-z0-9_.-]{1,79}$/),
  routineSetting,
);
export type RoutineSetting = z.infer<typeof routineSetting>;

export interface ChannelRoutine {
  id: string;
  label: string;
  trigger: 'schedule' | 'inbound';
  action?: string;
}

export function configuredRoutine(raw: unknown, id: string): RoutineSetting {
  if (raw === null || typeof raw !== 'object' || !('routines' in raw)) return {};
  return routineSettings.safeParse(raw.routines).data?.[id] ?? {};
}

/** Publishing permissions belong to the X account that was connected when they were saved. */
export function activeRoutineSetting(
  config: unknown,
  id: string,
  version: number,
  connectionMinimum: number,
): RoutineSetting {
  const setting = configuredRoutine(config, id);
  if (version >= connectionMinimum || (id !== X_PUBLISH_ROUTINE && id !== X_REPLY_ROUTINE))
    return setting;
  const {
    editorialPolicy: _editorialPolicy,
    monitorEngagement: _monitorEngagement,
    enabled: _enabled,
    ...guidance
  } = setting;
  return guidance;
}
