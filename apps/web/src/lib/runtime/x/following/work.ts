import { sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import type { JobRecord } from '@/lib/queue/types';
import { relationshipPage, XFollowingError } from '@/lib/runtime/x/following/provider';
import { reconcileFollowing } from '@/lib/runtime/x/following/reconcile';
import { currentFollowing } from '@/lib/runtime/x/following/store';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { lockXWork } from '@/lib/runtime/x/work';

const minute = 60_000;
const syncInterval = 7 * 24 * 60 * minute;
const pageSize = 200;

/** Protect the accounts the administrator pinned, also after they change their handle. */
export async function applyFollowingPins(tx: Tx, agentId: string) {
  const pins = JSON.stringify((await currentFollowing(tx, agentId)).pins);
  await tx.execute(sql`update x_following f set pin_handle=case
    when pin_handle in (select jsonb_array_elements_text(${pins}::jsonb)) then pin_handle
    when f.username in (select jsonb_array_elements_text(${pins}::jsonb)) then f.username end
    from x_reply_credentials c where c.agent_id=f.agent_id and c.user_id=f.account_id and f.agent_id=${agentId}
    and (f.pinned or f.username in (select jsonb_array_elements_text(${pins}::jsonb)))`);
}

/** Refresh Orbit's copy of the account's following list, which the limits and the agent read. */
export async function syncFollowing(job: JobRecord, signal: AbortSignal) {
  const defer = (ms: number) => ({ deferUntil: new Date(Date.now() + ms) });
  return db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work) return;
    const { agent } = work;
    if (
      !canAcceptBackgroundWork(agent.lifecycle) ||
      !agent.enabledTools.some((tool) => tool === 'x.follow' || tool === 'x.unfollow')
    )
      return defer(60 * minute);
    const credential = await getXUserToken(tx, agent.id);
    if (!credential.token) return defer(60 * minute);
    const account = credential.connection.userId;
    const access = { token: credential.token, fetch: xReader(agent.id, tx) };
    await tx.execute(
      sql`insert into x_following_sync(agent_id,account_id) values(${agent.id},${account}) on conflict do nothing`,
    );
    const [sync] = await tx.execute<{ cursor: string | null; generation: string }>(
      sql`select * from x_following_sync where agent_id=${agent.id} and account_id=${account} for update`,
    );
    let page;
    try {
      if (await reconcileFollowing(tx, agent.id, account, access, signal)) return defer(1000);
      page = await relationshipPage(access, account, sync.cursor, signal, pageSize);
    } catch (error) {
      if (error instanceof XReadLimitError) return { deferUntil: error.renewsAt };
      if (!(error instanceof XFollowingError)) throw error;
      if (error.status === 429)
        return error.retryAt ? { deferUntil: error.retryAt } : defer(15 * minute);
      if (error.status === 400 && sync.cursor)
        await tx.execute(
          sql`update x_following_sync set cursor=null,generation=gen_random_uuid() where agent_id=${agent.id} and account_id=${account}`,
        );
      return defer(60 * minute);
    }
    const { pins } = await currentFollowing(tx, agent.id);
    if (page.users.length)
      await tx.execute(sql`insert into x_following(agent_id,account_id,target_id,username,state,pin_handle,generation)
        select ${agent.id},${account},id,username,'following',case when username in (select jsonb_array_elements_text(${JSON.stringify(pins)}::jsonb)) then username end,${sync.generation}::uuid
        from jsonb_to_recordset(${JSON.stringify(page.users)}::jsonb) as u(id text,username text)
        on conflict(agent_id,account_id,target_id) do update set username=excluded.username,state='following',generation=excluded.generation,pin_handle=coalesce(x_following.pin_handle,excluded.pin_handle)`);
    if (page.cursor) {
      await tx.execute(
        sql`update x_following_sync set cursor=${page.cursor} where agent_id=${agent.id} and account_id=${account}`,
      );
      return defer(1000);
    }
    await tx.execute(
      sql`delete from x_following where agent_id=${agent.id} and account_id=${account} and generation is distinct from ${sync.generation}::uuid and state='following'`,
    );
    await tx.execute(
      sql`update x_following_sync set generation=gen_random_uuid(),cursor=null,synced_at=now() where agent_id=${agent.id} and account_id=${account}`,
    );
    return defer(syncInterval);
  });
}
