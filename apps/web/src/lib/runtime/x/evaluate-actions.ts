import { proposalTypes } from '@/lib/policy/scopes';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';

/** Discovery keeps its legacy proposal vocabulary until the reply grant is enabled. */
export function xEvaluateActionTypes(sourceKind: unknown, enabledTools: readonly string[]) {
  if (sourceKind === 'following') return [];
  if (enabledTools.includes(X_REPLY_ACTION)) return [X_REPLY_ACTION];
  return sourceKind === 'mention' || sourceKind === 'feed-post' ? [] : proposalTypes;
}
