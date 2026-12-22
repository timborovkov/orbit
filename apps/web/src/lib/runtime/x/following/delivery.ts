import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Tx } from '@/lib/db';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { xFailure } from '@/lib/runtime/x/credits';
import {
  relationshipStatus,
  remoteFollowingCount,
  writeFollowing,
  XFollowingError,
  xId,
} from '@/lib/runtime/x/following/provider';
import { handle } from '@/lib/runtime/x/following/settings';
import {
  currentFollowing,
  occupiedSlots,
  relationshipCount,
} from '@/lib/runtime/x/following/store';
import { getXUserToken, refreshXOutboundCredential } from '@/lib/runtime/x/oauth';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { OTHER_AGENT_ACCOUNT, runByAnotherAgent } from '@/lib/runtime/x/reply';

const binding = z.object({
  accountId: xId,
  targetId: xId,
  connectionId: z.uuid(),
  username: handle,
  reason: z.string().min(1).max(1000),
});
async function validate(tx: Tx, intent: ActionIntent) {
  const p = binding.safeParse(intent.payload);
  if (!p.success) return 'Invalid following proposal.';
  const { accountId, targetId, connectionId, username } = p.data;
  const current = await currentFollowing(tx, intent.agentId);
  if (targetId === accountId) return 'An account cannot follow itself.';
  const [sync] =
    await tx.execute(sql`select s.synced_at from x_following_sync s join x_reply_credentials c using(agent_id)
    where c.agent_id=${intent.agentId} and c.connection_id=${connectionId} and c.user_id=s.account_id and c.user_id=${accountId}
    and c.revoked_at is null and c.oauth_scopes @> array['follows.read','follows.write']`);
  if (!sync?.synced_at) return 'Reconnect the X account and complete the following sync.';
  const [row] = await tx.execute(
    sql`select *,followed_at::text as relationship_revision from x_following where agent_id=${intent.agentId} and account_id=${accountId} and target_id=${targetId}`,
  );
  if (intent.actionType === 'x.follow') {
    if (row) return 'This account is already followed or pending.';
    if (await runByAnotherAgent(tx, intent.agentId, targetId)) return OTHER_AGENT_ACCOUNT;
    if ((await occupiedSlots(tx, intent.agentId, accountId, intent.id)) >= current.cap)
      return 'The following cap has been reached.';
  } else if (
    !row?.managed ||
    row.relationship_revision !== intent.payload.followedAt ||
    row.pinned ||
    current.pins.includes(username) ||
    current.pins.includes(String(row.username))
  )
    return 'Only unpinned agent-managed accounts can be removed.';
  if (
    intent.actionType === 'x.unfollow' &&
    (await relationshipCount(tx, intent.agentId, accountId)) <= current.target
  )
    return 'The following list is already within its target.';
  return undefined;
}
export function followingAction(type: 'x.follow' | 'x.unfollow'): ChannelAction {
  return {
    type,
    label: type === 'x.follow' ? 'Follow on X' : 'Unfollow on X',
    provider: 'x-api',
    alwaysRequiresApproval: type === 'x.unfollow',
    reviewInShadow: true,
    requiresDispatchMarker: true,
    refreshCredentials: refreshXOutboundCredential,
    validateApproval: validate,
    async reserveDispatch(tx, row) {
      const reserved =
        await tx.execute(sql`insert into x_following_dispatch(intent_id,agent_id,account_id,target_id,action_type)
        select id,agent_id,payload->>'accountId',payload->>'targetId',action_type from action_intents where id=${row.intentId} on conflict do nothing returning intent_id`);
      return reserved.length ? undefined : 'A prior change is awaiting reconciliation.';
    },
    async releaseBeforeSend(tx, row) {
      await tx.execute(sql`delete from x_following_dispatch where intent_id=${row.intentId}`);
    },
    async prepareDelivery(tx, row, intent) {
      const error = await validate(tx, intent);
      if (error) return { error };
      const p = binding.parse(intent.payload);
      const credential = await getXUserToken(tx, row.agentId, false);
      if (!credential.token) return { error: 'Reconnect the X account.' };
      const access = { token: credential.token, fetch: xReader(row.agentId, tx) };
      const settings = await currentFollowing(tx, row.agentId);
      const pins = settings.pins;
      return {
        recipients: intent.recipients,
        send: async (signal) => {
          const release = () =>
            tx.execute(sql`delete from x_following_dispatch where intent_id=${row.intentId}`);
          let attempted = false;
          try {
            const live = await relationshipStatus(access, p.accountId, p.targetId, signal);
            if (type === 'x.follow' && live.state !== 'removed') {
              await release();
              return {
                ok: false,
                retryable: false,
                error: 'Already followed or pending on X. Refresh the following list.',
              };
            }
            if (type === 'x.unfollow' && pins.includes(live.username)) {
              await release();
              return { ok: false, retryable: false, error: 'This account is now pinned.' };
            }
            if (type === 'x.follow') {
              const remoteCount = await remoteFollowingCount(access, p.accountId, signal);
              const [confirmed] = await tx.execute<{ count: number }>(
                sql`select count(*)::int as count from x_following where agent_id=${row.agentId} and account_id=${p.accountId} and state='following'`,
              );
              const slots = await occupiedSlots(tx, row.agentId, p.accountId, intent.id);
              if (slots + Math.max(0, remoteCount - confirmed.count) >= settings.cap) {
                await release();
                return {
                  ok: false,
                  retryable: false,
                  error: 'The X account has reached its following cap.',
                };
              }
            }
            attempted = true;
            const state =
              type === 'x.unfollow' && live.state === 'removed' && live.certain
                ? 'removed'
                : await writeFollowing(
                    access,
                    p.accountId,
                    p.targetId,
                    type === 'x.follow',
                    signal,
                  );
            if (state === 'removed')
              await tx.execute(
                sql`delete from x_following where agent_id=${row.agentId} and account_id=${p.accountId} and target_id=${p.targetId}`,
              );
            else
              await tx.execute(sql`insert into x_following(agent_id,account_id,target_id,username,state,managed,reason,followed_at,pin_handle,generation)
          select ${row.agentId},${p.accountId},${p.targetId},${live.username},${state},true,${p.reason},now(),${pins.find((handle) => handle === p.username || handle === live.username) ?? null},generation from x_following_sync where agent_id=${row.agentId} and account_id=${p.accountId}`);
            await release();
            return { ok: true, id: p.targetId, raw: { state } };
          } catch (e) {
            if (e instanceof XReadLimitError) {
              await release();
              return { ok: false, retryable: true, retryAt: e.renewsAt, error: e.message };
            }
            if (!attempted || (e instanceof XFollowingError && e.status < 500)) await release();
            return {
              ok: false,
              retryable: e instanceof XFollowingError && e.status === 429,
              retryAt: e instanceof XFollowingError ? e.retryAt : undefined,
              error:
                e instanceof XFollowingError
                  ? xFailure(e.status, 'X rejected the relationship change.')
                  : attempted
                    ? 'Relationship change unconfirmed. Reconcile with X before retrying.'
                    : 'Could not verify the X relationship before sending.',
            };
          }
        },
      };
    },
  };
}
