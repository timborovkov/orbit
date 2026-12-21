import { sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { enqueueChannelEvent } from '@/lib/runtime/channels/ingest';
import { relationshipPage, XFollowingError } from '@/lib/runtime/x/following/provider';

export async function discoverFollowers(
  tx: Tx,
  agentId: string,
  account: string,
  connectionId: string,
  configurationId: string,
  token: string,
  signal: AbortSignal,
) {
  await tx.execute(
    sql`insert into x_follower_sync(agent_id, account_id) values(${agentId}, ${account}) on conflict do nothing`,
  );
  const [sync] = await tx.execute<{
    generation: string;
    cursor: string | null;
    synced_at: string | null;
  }>(
    sql`select * from x_follower_sync where agent_id=${agentId} and account_id=${account} for update`,
  );
  let page;
  try {
    page = await relationshipPage(token, account, sync.cursor, signal, 'followers');
  } catch (error) {
    if (!(error instanceof XFollowingError)) throw error;
    if (sync.cursor && error.status === 400) {
      await tx.execute(
        sql`update x_follower_sync set cursor=null,generation=gen_random_uuid() where agent_id=${agentId} and account_id=${account}`,
      );
    }
    return { deferUntil: error.retryAt ?? new Date(Date.now() + 900000) };
  }
  if (page.users.length)
    await tx.execute(sql`insert into x_followers(agent_id,account_id,target_id,username,generation,pending_since)
    select ${agentId},${account},id,username,${sync.generation}::uuid,case when ${Boolean(sync.synced_at)} then now() end
    from jsonb_to_recordset(${JSON.stringify(page.users)}::jsonb) as u(id text,username text)
    on conflict(agent_id,account_id,target_id) do update set username=excluded.username,generation=excluded.generation`);
  if (page.cursor) {
    await tx.execute(
      sql`update x_follower_sync set cursor=${page.cursor} where agent_id=${agentId} and account_id=${account}`,
    );
    return { deferUntil: new Date(Date.now() + 1000) };
  }
  await tx.execute(
    sql`delete from x_followers where agent_id=${agentId} and account_id=${account} and generation<>${sync.generation}::uuid`,
  );
  // An existing outgoing relationship consumes the follow-back opportunity for this arrival.
  await tx.execute(sql`update x_followers f set pending_since=null from x_following g
    where f.agent_id=${agentId} and f.account_id=${account} and f.pending_since is not null
    and (g.agent_id,g.account_id,g.target_id)=(f.agent_id,f.account_id,f.target_id)`);
  const candidates = await tx.execute<{ target_id: string; username: string }>(
    sql`select target_id,username from x_followers f where agent_id=${agentId} and account_id=${account} and pending_since is not null order by pending_since,target_id limit 12`,
  );
  if (candidates.length) {
    const ids = candidates.map((c) => c.target_id);
    await enqueueChannelEvent(
      tx,
      {
        agentId,
        channel: 'x',
        accountId: account,
        externalId: 'followers:' + sync.generation,
        text:
          'These people recently followed this X account: ' +
          candidates.map((c) => '@' + c.username).join(', ') +
          '. Evaluate any relevant candidates against admin following guidance. Use search or feed evidence if needed. You may skip every candidate. Never reply to this routine.',
        payload: { kind: 'following', accountId: account, connectionId, newFollowerIds: ids },
      },
      configurationId,
    );
    await tx.execute(
      sql`update x_followers set pending_since=null where agent_id=${agentId} and account_id=${account} and target_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`,
    );
  }
  await tx.execute(
    sql`update x_follower_sync set generation=gen_random_uuid(),cursor=null,synced_at=now() where agent_id=${agentId} and account_id=${account}`,
  );
}
