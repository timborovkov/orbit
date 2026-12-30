import { EMAIL_SEND_ACTION } from '@/lib/runtime/outbound/types';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { DM_ACTION } from '@/lib/runtime/x/dm/input';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_ENGAGE_GRANT, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';

/** The one choice an administrator makes about a kind of work. */
export type ActivityMode = 'off' | 'read' | 'ask' | 'auto';

/**
 * What an agent needs to do each kind of work. A permission here that is also among the actions
 * that ask first waits for approval; nothing else records the choice.
 */
export const routinePermissions: Record<string, readonly string[]> = {
  [X_PUBLISH_ROUTINE]: [X_POST_ACTION],
  [X_DISCOVERY_ROUTINE]: [X_ENGAGE_GRANT],
  [X_REPLY_ROUTINE]: [X_REPLY_ACTION],
  [X_DM_ROUTINE]: [DM_ACTION],
  [followingRoutine]: ['x.follow', 'x.unfollow'],
  [EMAIL_REPLY_ROUTINE]: [EMAIL_SEND_ACTION],
};
