import { createHash } from 'node:crypto';

import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { browserFollowExists } from '@/lib/runtime/browser/submit';
import type { OutboundProposal } from '@/lib/runtime/sessions/types';
import { xFailure } from '@/lib/runtime/x/credits';
import { resolveFollowingUser, XFollowingError } from '@/lib/runtime/x/following/provider';
import { currentFollowing, occupiedSlots } from '@/lib/runtime/x/following/store';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { OTHER_AGENT_ACCOUNT, runByAnotherAgent } from '@/lib/runtime/x/reply';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents } from '@/lib/schema';

/** The account behind a handle, from a post Orbit saw recently or else from X. */
async function resolveAccount(
  tx: Tx,
  agentId: string,
  username: string,
  token: string,
  signal: AbortSignal,
): Promise<{ id: string } | { error: string }> {
  const [seen] = await tx
    .select({ id: sourceEvents.authorId })
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sql`lower(${sourceEvents.authorUsername})`, username),
        isNotNull(sourceEvents.authorId),
        gte(sourceEvents.ingestedAt, sql`now() - interval '7 days'`),
      ),
    )
    .orderBy(desc(sourceEvents.ingestedAt))
    .limit(1);
  if (seen?.id) return { id: seen.id };
  try {
    const access = { token, fetch: xReader(agentId, tx) };
    return { id: (await resolveFollowingUser(access, username, signal)).id };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof XReadLimitError) return { error: error.message };
    if (error instanceof XFollowingError)
      return {
        error: xFailure(
          error.status,
          error.status === 429 || error.status >= 500
            ? 'X did not answer. Try again later.'
            : 'X does not know this account.',
        ),
      };
    throw error;
  }
}

/** The caller holds the agent lock. */
export async function proposeFollowing(
  tx: Tx,
  agentId: string,
  type: 'x.follow' | 'x.unfollow',
  { username, reason, postId }: { username: string; reason: string; postId?: string },
  signal: AbortSignal,
): Promise<OutboundProposal | { error: string }> {
  const [settings, credential] = await Promise.all([
    currentFollowing(tx, agentId),
    getXUserToken(tx, agentId),
  ]);
  if (!credential.token || !credential.connection.oauthScopes.includes('follows.write'))
    return { error: 'An administrator must connect X with access to following.' };
  const { userId: accountId, connectionId } = credential.connection;
  const [[listed], [{ total, synced }]] = await Promise.all([
    tx.execute<{
      target_id: string;
      managed: boolean;
      pinned: boolean;
      relationship_revision: string | null;
    }>(
      sql`select *,followed_at::text as relationship_revision from x_following where agent_id=${agentId} and account_id=${accountId} and lower(username)=${username}`,
    ),
    tx.execute<{ total: number; synced: boolean }>(
      sql`select (select count(*)::int from x_following where agent_id=${agentId} and account_id=${accountId}) as total,
      exists(select 1 from x_following_sync where agent_id=${agentId} and account_id=${accountId} and synced_at is not null) as synced`,
    ),
  ]);
  if (!synced) return { error: 'Orbit has not read your following list yet. Try again later.' };
  let targetId = listed?.target_id;
  if (type === 'x.follow') {
    if (listed || (await browserFollowExists(tx, agentId, username)))
      return { error: 'This account is already followed, or the request is pending.' };
    const account = await resolveAccount(tx, agentId, username, credential.token, signal);
    if ('error' in account) return account;
    if (account.id === accountId) return { error: 'This is your own account.' };
    if (await runByAnotherAgent(tx, agentId, account.id)) return { error: OTHER_AGENT_ACCOUNT };
    targetId = account.id;
    if ((await occupiedSlots(tx, agentId, accountId)) >= settings.cap)
      return { error: `The limit of ${settings.cap} followed accounts is reached.` };
  } else if (!listed?.managed || listed.pinned || settings.pins.includes(username))
    return { error: 'You can only unfollow accounts you followed yourself that are not pinned.' };
  else if (total <= settings.target)
    return { error: `You follow ${total} accounts, within the target of ${settings.target}.` };

  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([type, accountId, targetId, settings, listed?.relationship_revision ?? null]),
    )
    .digest('hex');
  const [existing] = await tx.execute(
    sql`select i.id from action_intents i left join outbound_actions o on o.intent_id=i.id where i.agent_id=${agentId} and i.action_type in ('x.follow','x.unfollow') and i.payload->>'accountId'=${accountId} and i.payload->>'targetId'=${targetId} and (
      i.review_status='pending' or o.status in ('queued','sending')
      or exists(select 1 from x_following_dispatch h where h.intent_id=i.id)
      or (${type}='x.follow' and i.action_type='x.follow' and o.status='failed'
        and o.completed_at > now() - interval '24 hours')
      or (i.review_status='rejected' and i.review_note is distinct from 'expired' and i.payload->>'fingerprint'=${fingerprint})
    ) limit 1`,
  );
  if (existing)
    return {
      error: 'This change is already waiting, was rejected, or failed within the last day.',
    };
  return {
    candidate: {
      type,
      recipients: ['x:' + targetId],
      payload: {
        accountId,
        connectionId,
        targetId,
        username,
        reason,
        followedAt: listed?.relationship_revision,
        evidence: postId ? `https://x.com/i/status/${postId}` : undefined,
        fingerprint,
        pinned: settings.pins.includes(username),
      },
    },
  };
}
