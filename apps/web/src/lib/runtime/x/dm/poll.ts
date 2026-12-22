import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { isDoNotContact, recordOptOut } from '@/lib/policy/do-not-contact';
import type { JobRecord } from '@/lib/queue/types';
import { postToMission } from '@/lib/runtime/sessions/store';
import { xFailure } from '@/lib/runtime/x/credits';
import { DM_WAITING, dmOptOut, dmPeer, dmReady } from '@/lib/runtime/x/dm/input';
import { dmPage } from '@/lib/runtime/x/dm/provider';
import { reconcileDmDelivery } from '@/lib/runtime/x/dm/reconcile';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { lockXWork, recordXPoll, xReadLimitResult } from '@/lib/runtime/x/work';
import { xReplyCredentials } from '@/lib/schema';

type Connection = typeof xReplyCredentials.$inferSelect;
const partialPage = z.object({
  errors: z.array(z.unknown()).nonempty(),
  data: z.array(z.unknown()),
});
const interval = 15 * 60_000;
const defer = (delay = interval) => ({ deferUntil: new Date(Date.now() + delay) });

async function persistPage(
  tx: Tx,
  connection: Connection,
  page: typeof dmPage._output,
  shadow: boolean,
) {
  const handles = new Map(page.includes?.users?.map((user) => [user.id, user.username]));
  for (const event of page.data) {
    const peer = dmPeer(event.dm_conversation_id, connection.userId, event.sender_id);
    if (!peer || event.event_type !== 'MessageCreate' || !event.text?.trim()) continue;
    const inbound = event.sender_id === peer;
    const stop = inbound && dmOptOut(event.text);
    const handle = handles.get(peer);
    const [thread] = await tx.execute<{ id: string }>(sql`
      INSERT INTO x_dm_threads(agent_id, account_id, conversation_id, peer_id, identity_id,
        last_message_at, peer_handle, opted_out_event_id)
      VALUES (${connection.agentId}, ${connection.userId}, ${event.dm_conversation_id}, ${peer},
        observe_person_identity('x',${peer}), ${event.created_at}, ${handle ?? null}, ${stop ? event.id : null})
      ON CONFLICT(agent_id,account_id,conversation_id) DO UPDATE SET
        last_message_at=greatest(x_dm_threads.last_message_at,excluded.last_message_at),
        peer_handle=coalesce(excluded.peer_handle,x_dm_threads.peer_handle),
        opted_out_event_id=coalesce(x_dm_threads.opted_out_event_id,excluded.opted_out_event_id)
      RETURNING id`);
    if (stop)
      await recordOptOut(tx, {
        recipient: `x:${peer}`,
        evidence: `X direct message ${event.id}`,
        actor: 'system:x-dm',
        agentId: connection.agentId,
      });
    const eligible =
      inbound &&
      connection.dmRepliesSince &&
      Date.parse(event.created_at) >= connection.dmRepliesSince.getTime();
    await tx.execute(sql`INSERT INTO x_dm_messages(thread_id, agent_id, account_id, connection_id,
      event_id,sender_id,occurred_at,ingested_at,body,review_required,status) VALUES (${thread.id},${connection.agentId},
      ${connection.userId},${connection.connectionId},${event.id},${event.sender_id},${event.created_at},
      now(),${event.text},${shadow || connection.dmReplyMode !== 'automatic'},${stop ? 'Opted out' : eligible ? 'received' : 'History'})
      ON CONFLICT(agent_id,account_id,event_id) DO NOTHING`);
  }
}

/** Tell the agent about messages it may answer, once the history around them is complete. */
async function releaseMessages(tx: Tx, c: Connection) {
  const rows = await tx.execute<{
    id: string;
    eligible: boolean;
    thread_id: string;
    peer_id: string;
    peer_handle: string | null;
    occurred_at: string;
    body: string;
  }>(sql`
    SELECT m.id, m.thread_id, m.occurred_at, m.body, t.peer_id, t.peer_handle,
      (t.opted_out_event_id IS NULL AND m.occurred_at >= ${c.dmRepliesSince?.toISOString() ?? null}::timestamptz) IS TRUE AS eligible
    FROM x_dm_messages m JOIN x_dm_threads t ON t.id=m.thread_id
    WHERE m.agent_id=${c.agentId} AND m.connection_id=${c.connectionId} AND m.status='received'
    ORDER BY m.occurred_at,m.event_id::numeric`);
  for (const row of rows) {
    const eligible = row.eligible && !(await isDoNotContact(tx, `x:${row.peer_id}`));
    if (eligible)
      await postToMission(tx, c.agentId, {
        key: `x_dm:${row.id}`,
        source: 'external',
        type: 'x direct message',
        body: JSON.stringify({
          messageId: row.id,
          threadId: row.thread_id,
          from: { id: row.peer_id, username: row.peer_handle ?? undefined },
          sentAt: new Date(row.occurred_at).toISOString(),
          text: row.body,
        }),
      });
    await tx.execute(
      sql`UPDATE x_dm_messages SET status=${eligible ? DM_WAITING : 'History'} WHERE id=${row.id}`,
    );
  }
}

export async function processDmPoll(job: JobRecord, signal: AbortSignal, fetchImpl = fetch) {
  const snapshot = await db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work?.connection.dmEnabledAt) return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle) || !dmReady(work.connection.oauthScopes))
      return { wait: true } as const;
    const token = await getXUserToken(tx, work.agent.id);
    if (!token.token) {
      await tx
        .update(xReplyCredentials)
        .set({
          dmPollResult: token.retryable
            ? 'X authorization temporarily unavailable. Orbit will retry.'
            : 'X authorization failed. Reconnect the account.',
        })
        .where(eq(xReplyCredentials.agentId, work.agent.id));
    }
    return token;
  });
  if (!snapshot) return;
  if ('wait' in snapshot) return defer();
  if (!snapshot.token || !dmReady(snapshot.connection.oauthScopes))
    return defer(Math.max(interval, (snapshot.retryAt?.getTime() ?? 0) - Date.now()));
  const c = snapshot.connection;
  const url = new URL('https://api.x.com/2/dm_events');
  url.search = new URLSearchParams({
    event_types: 'MessageCreate',
    // X cannot be asked for newer events only, so a small page keeps the regular check cheap.
    max_results: c.dmPageToken ? '100' : '10',
    'dm_event.fields': 'created_at,sender_id,dm_conversation_id',
    expansions: 'sender_id',
    ...(c.dmPageToken ? { pagination_token: c.dmPageToken } : {}),
  }).toString();
  const read = xReader(c.agentId, undefined, fetchImpl);
  const lookup = () =>
    read(url, {
      headers: { Authorization: 'Bearer ' + snapshot.token },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    }).catch((error: unknown) => (error instanceof XReadLimitError ? error : null));
  const waitForReads = async (limit: XReadLimitError) => {
    await recordXPoll(c, { dmPollResult: xReadLimitResult });
    return { deferUntil: limit.renewsAt };
  };
  let response = await lookup();
  if (response instanceof XReadLimitError) return waitForReads(response);
  let body: unknown = response?.ok ? await response.json().catch(() => null) : null;
  // An unavailable sender expansion can produce partial data and errors together.
  // Refetch only the events before advancing the cursor or releasing any replies.
  if (partialPage.safeParse(body).success) {
    url.searchParams.delete('expansions');
    response = await lookup();
    if (response instanceof XReadLimitError) return waitForReads(response);
    body = response?.ok ? await response.json().catch(() => null) : null;
  }
  const parsed = response?.ok && dmPage.safeParse(body);
  return db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work?.connection.dmEnabledAt) return;
    const current = work.connection;
    if (
      current.dmPageToken !== c.dmPageToken ||
      current.dmWatermark !== c.dmWatermark ||
      current.encryptedToken !== c.encryptedToken ||
      !canAcceptBackgroundWork(work.agent.lifecycle)
    )
      return defer();
    const where = eq(xReplyCredentials.agentId, c.agentId);
    if (!parsed || !parsed.success) {
      const status = response?.status;
      await tx
        .update(xReplyCredentials)
        .set({
          dmPollResult:
            status === 401 || status === 403
              ? 'X denied DM access. Check app access and reconnect.'
              : xFailure(status, 'DM lookup failed. Orbit will retry.'),
          ...(status === 400 && c.dmPageToken ? { dmPageToken: null, dmHighWater: null } : {}),
        })
        .where(where);
      return defer(
        Math.max(interval, ((response && xRetryAt(response)?.getTime()) || 0) - Date.now()),
      );
    }
    const page = parsed.data;
    await persistPage(tx, current, page, work.agent.lifecycle === 'shadow');
    const ids = page.data.map((e) => BigInt(e.id));
    const reached = Boolean(c.dmWatermark && ids.some((id) => id <= BigInt(c.dmWatermark!)));
    const next = reached ? null : (page.meta.next_token ?? null);
    if (next && next === c.dmPageToken) {
      await tx
        .update(xReplyCredentials)
        .set({
          dmPageToken: null,
          dmHighWater: null,
          dmPollResult: 'Repeated X pagination token. Restarting the sync.',
        })
        .where(where);
      return defer();
    }
    const highest = ids
      .reduce((a, b) => (a > b ? a : b), BigInt(c.dmHighWater ?? c.dmWatermark ?? '0'))
      .toString();
    if (!next) {
      await reconcileDmDelivery(tx, c.agentId, c.userId, c.connectionId);
      await releaseMessages(tx, current);
    }
    const gap = c.dmPolledAt && Date.now() - c.dmPolledAt.getTime() > 30 * 86400_000;
    await tx
      .update(xReplyCredentials)
      .set({
        dmPageToken: next,
        dmWatermark: next ? c.dmWatermark : highest,
        dmHighWater: next ? highest : null,
        dmPolledAt: next ? c.dmPolledAt : new Date(),
        dmPollResult: next
          ? 'Syncing message history.'
          : gap
            ? 'Synced. X history before the last 30 days is unavailable.'
            : 'DM inbox up to date.',
      })
      .where(where);
    return defer(next ? 1000 : interval);
  });
}
