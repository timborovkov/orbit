import { sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { recordOutboundUsage } from '@/lib/runtime/outbound/usage';
import {
  relationshipStatus,
  type XAccess,
  XFollowingError,
} from '@/lib/runtime/x/following/provider';

/** A dispatch marker survives a worker crash between the X write and our commit. */
export async function reconcileFollowing(
  tx: Tx,
  agent: string,
  account: string,
  access: XAccess,
  signal: AbortSignal,
) {
  const holds = await tx.execute<{
    intent_id: string;
    target_id: string;
    action_type: string;
    reason: string;
  }>(sql`select h.*,i.payload->>'reason' as reason from x_following_dispatch h join outbound_actions o using(intent_id) join action_intents i on i.id=h.intent_id
    where h.agent_id=${agent} and h.account_id=${account} and o.status in ('failed','blocked') order by o.completed_at limit 5`);
  for (const hold of holds) {
    const status = await relationshipStatus(access, account, hold.target_id, signal).catch(
      (error) => {
        if (error instanceof XFollowingError && error.status === 404)
          return { state: 'removed', username: '', certain: true } as const;
        throw error;
      },
    );
    if (status.state === 'removed' && hold.action_type === 'x.unfollow' && !status.certain) {
      // It may still be followed, so the row stays and the change counts as not made.
    } else if (status.state === 'removed') {
      await tx.execute(
        sql`delete from x_following where agent_id=${agent} and account_id=${account} and target_id=${hold.target_id}`,
      );
    } else {
      await tx.execute(sql`insert into x_following(agent_id,account_id,target_id,username,state,managed,reason,followed_at,generation)
        select ${agent},${account},${hold.target_id},${status.username},${status.state},${hold.action_type === 'x.follow'},${hold.reason},now(),generation from x_following_sync where agent_id=${agent} and account_id=${account}
        on conflict(agent_id,account_id,target_id) do update set state=excluded.state,username=excluded.username,generation=excluded.generation,
        managed=x_following.managed or excluded.managed,
        reason=case when excluded.managed then excluded.reason else x_following.reason end,
        followed_at=case when excluded.managed then coalesce(x_following.followed_at,excluded.followed_at) else x_following.followed_at end`);
    }
    const achieved =
      hold.action_type === 'x.follow'
        ? status.state !== 'removed'
        : status.state === 'removed' && status.certain;
    if (achieved) await recordOutboundUsage(tx, agent, 1);
    await tx.execute(
      sql`update outbound_actions set status=case when ${achieved} then 'sent' else 'failed' end, provider_message_id=case when ${achieved} then ${hold.target_id} else null end,provider_result=jsonb_build_object('reconciled',true,'state',${status.state}::text),reason=${achieved ? 'Reconciled with X.' : 'X does not show the approved change.'} where intent_id=${hold.intent_id}`,
    );
    await tx.execute(sql`delete from x_following_dispatch where intent_id=${hold.intent_id}`);
  }
  // Protected accounts can accept or decline a request without appearing in the last snapshot.
  const pending = await tx.execute<{
    target_id: string;
  }>(sql`select f.target_id from x_following f join x_following_sync s using(agent_id,account_id)
    where f.agent_id=${agent} and f.account_id=${account} and f.state='pending' and f.generation is distinct from s.generation order by f.target_id limit 5`);
  for (const row of pending) {
    const status = await relationshipStatus(access, account, row.target_id, signal).catch(
      (error) => {
        if (error instanceof XFollowingError && error.status === 404)
          return { state: 'removed', username: '', certain: true } as const;
        throw error;
      },
    );
    if (status.state === 'removed' && !status.certain) continue;
    if (status.state === 'removed')
      await tx.execute(
        sql`delete from x_following where agent_id=${agent} and account_id=${account} and target_id=${row.target_id}`,
      );
    else
      await tx.execute(
        sql`update x_following f set state=${status.state},username=${status.username},generation=s.generation from x_following_sync s where s.agent_id=f.agent_id and s.account_id=f.account_id and f.agent_id=${agent} and f.account_id=${account} and f.target_id=${row.target_id}`,
      );
  }
  return pending.length === 5 || holds.length === 5;
}
