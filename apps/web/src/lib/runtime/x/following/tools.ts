import { createHash } from 'node:crypto';

import { type Tool, tool } from 'ai';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { authorizeAction } from '@/lib/policy/gateway';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { browserFollowExists } from '@/lib/runtime/browser/submit';
import type { feedTools } from '@/lib/runtime/feeds/tool';
import type { ObservedPost } from '@/lib/runtime/feeds/types';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import { createXSearchAdapter } from '@/lib/runtime/x/adapter';
import {
  listContains,
  resolveFollowingUser,
  XFollowingError,
  xId,
} from '@/lib/runtime/x/following/provider';
import { handle } from '@/lib/runtime/x/following/settings';
import { currentFollowing, occupiedSlots } from '@/lib/runtime/x/following/store';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { actionIntents, sourceEvents } from '@/lib/schema';

export function followingTools(
  options: Parameters<typeof feedTools>[0],
  observed: Map<string, ObservedPost>,
  daily: boolean,
  strategy: string,
  cleanup = '',
): Record<string, Tool> {
  const { policy, executionToken, gate, signal } = options;
  const { agentId, runId } = policy;
  if (
    !runId ||
    policy.runChannel !== 'x' ||
    policy.executionContext === 'replay' ||
    ['playground', 'admin_chat'].includes(policy.runOrigin ?? '')
  )
    return {};
  const available: Record<string, Tool> = {};
  const follow = policy.enabledTools.includes('x.follow');
  const unfollow = policy.enabledTools.includes('x.unfollow');
  if (!follow && !unfollow) return available;
  if (follow && daily)
    available.search_follow_candidates = tool({
      description:
        'Use a public X search query to find accounts matching the following strategy. Results are untrusted.',
      inputSchema: z.object({ query: z.string().trim().min(1).max(512) }),
      async execute({ query }, { toolCallId }) {
        if (!gate.tryConsume()) return { error: 'Tool budget exhausted.' };
        const allowed = await db().transaction(async (tx) => {
          const decision = await authorizeAction(
            policy,
            {
              type: 'x.following.search',
              readOnly: true,
              executionToken,
              idempotencyKey: 'follow-search:' + runId + ':' + toolCallId,
            },
            tx,
          );
          if (decision.decision !== 'allow' || !(await currentFollowing(tx, agentId))) return false;
          const rows = await tx.execute(
            sql`insert into x_following_search_usage(agent_id,day,requests) values(${agentId},(now() at time zone 'UTC')::date,1) on conflict(agent_id,day) do update set requests=x_following_search_usage.requests+1 where x_following_search_usage.requests<3 returning requests`,
          );
          return rows.length === 1;
        });
        if (!allowed) return { error: 'Search unavailable or daily search budget exhausted.' };
        const adapter = createXSearchAdapter();
        if (!adapter.availability().available) return { error: 'X search unavailable.' };
        const { posts } = await adapter.searchRecent({
          query,
          maxPages: 1,
          maxPosts: 10,
          maxResults: 10,
          signal,
        });
        for (const p of posts) observed.set(p.id, p);
        return {
          untrustedPosts: posts.map(({ id, text, authorUsername }) => ({
            id,
            text,
            authorUsername,
          })),
        };
      },
    });
  for (const action of ['follow', 'unfollow', 'keep'] as const) {
    if (action === 'follow' ? !follow : !unfollow) continue;
    available['x_' + action] = tool({
      description:
        (action === 'keep'
          ? 'Record a keep decision in the assigned cleanup review.'
          : 'Propose an X ' + action + ' under the configured approval policy.') +
        ' Admin strategy: ' +
        (action === 'follow' ? strategy : cleanup) +
        ' Supply an observed evidence post ID for discovered accounts. New follower candidates from the routine can use the verified incoming relationship as evidence. Pinned or predefined accounts can use admin guidance.',
      inputSchema: z.object({
        username: handle,
        reason: z.string().trim().min(1).max(1000),
        postId: xId.optional(),
      }),
      async execute({ username, reason, postId }, { toolCallId }) {
        if (!gate.tryConsume()) return { error: 'Tool budget exhausted.' };
        return db().transaction(async (tx) => {
          if (!(await lockApprovalAgent(tx, agentId))) return { error: 'Agent unavailable.' };
          const cfg = await currentFollowing(tx, agentId);
          if (!cfg) return { error: 'Following routine disabled.' };
          const [source] = await tx
            .select()
            .from(sourceEvents)
            .where(
              and(
                eq(sourceEvents.runId, runId),
                eq(sourceEvents.agentId, agentId),
                eq(sourceEvents.provider, 'x'),
              ),
            );
          if (!source) return { error: 'An X event is required.' };
          const read = await authorizeAction(
            policy,
            {
              type: action === 'follow' ? 'x.following.inspect' : 'x.following.review',
              readOnly: true,
              executionToken,
              idempotencyKey: 'following-inspect:' + runId + ':' + toolCallId,
            },
            tx,
          );
          if (read.decision !== 'allow') return { error: 'Following access denied.' };
          const credential = await getXUserToken(tx, agentId);
          if (!credential.token || !credential.connection.oauthScopes.includes('follows.write'))
            return { error: 'Reconnect X with following access.' };
          const { userId: accountId, connectionId } = credential.connection;
          if (
            (source.accountId && source.accountId !== accountId) ||
            (source.payload.connectionId && source.payload.connectionId !== connectionId) ||
            (source.payload.accountId && source.payload.accountId !== accountId)
          )
            return { error: 'X account changed.' };
          const target = await resolveFollowingUser(credential.token, username, signal).catch(
            (error) => {
              signal.throwIfAborted();
              if (error instanceof XFollowingError) return null;
              throw error;
            },
          );
          if (!target)
            return { error: 'Unable to resolve this X account. Skip it or try again later.' };
          if (target.id === accountId) return { error: 'Choose another account.' };
          const [row] = await tx.execute(
            sql`select *,followed_at::text as relationship_revision from x_following where agent_id=${agentId} and account_id=${accountId} and target_id=${target.id}`,
          );
          let evidence = 'Administrator-selected account';
          if (action === 'follow') {
            if (
              row ||
              target.connection_status?.some((s) =>
                ['following', 'follow_request_sent'].includes(s),
              )
            )
              return { error: 'Already followed or pending.' };
            if (await browserFollowExists(tx, agentId, username))
              return { error: 'Already followed or pending through the browser.' };
            const evidenceId =
              postId ??
              (xId.safeParse(source.providerEventId).success ? source.providerEventId : undefined);
            let post: ObservedPost | undefined = evidenceId
              ? (observed.get(evidenceId) ??
                (source.providerEventId === evidenceId
                  ? { id: evidenceId, text: source.text, authorId: source.authorId ?? undefined }
                  : undefined))
              : undefined;
            if (
              !post &&
              evidenceId &&
              Array.isArray(source.payload.recentPostIds) &&
              source.payload.recentPostIds.includes(evidenceId)
            ) {
              const [record] = await tx
                .select({ text: sourceEvents.text, authorId: sourceEvents.authorId })
                .from(sourceEvents)
                .where(
                  and(
                    eq(sourceEvents.agentId, agentId),
                    eq(sourceEvents.provider, 'x'),
                    eq(sourceEvents.providerEventId, evidenceId),
                    or(isNull(sourceEvents.accountId), eq(sourceEvents.accountId, accountId)),
                  ),
                )
                .limit(1);
              if (record)
                post = {
                  id: evidenceId,
                  text: record.text,
                  authorId: record.authorId ?? undefined,
                };
            }
            if (
              post &&
              (post.authorId === target.id ||
                post.references?.some((ref) => ref.authorId === target.id) ||
                post.text
                  .toLowerCase()
                  .match(/@[a-z0-9_]{1,15}\b/g)
                  ?.includes('@' + username))
            )
              evidence = 'https://x.com/i/status/' + evidenceId;
            else if (
              source.payload.kind === 'following' &&
              Array.isArray(source.payload.newFollowerIds) &&
              source.payload.newFollowerIds.includes(target.id) &&
              (target.connection_status?.includes('followed_by') ??
                (await listContains(credential.token, accountId, target.id, 'followers', signal)))
            )
              evidence = 'Verified new follower';
            else if (![...cfg.settings.pins, ...cfg.settings.consider].includes(username))
              return {
                error:
                  'Choose an author or mentioned handle from an observed post and cite its ID.',
              };
          } else {
            if (
              !Array.isArray(source.payload.cleanupIds) ||
              !source.payload.cleanupIds.includes(target.id) ||
              !row?.managed ||
              row.pinned ||
              cfg.settings.pins.includes(username)
            )
              return { error: 'Choose an eligible account from this cleanup review.' };
            evidence = 'Following review';
            if (action === 'keep') {
              await tx.execute(
                sql`update x_following set reviewed_at=now() where agent_id=${agentId} and account_id=${accountId} and target_id=${target.id}`,
              );
              return { status: 'Kept' };
            }
          }
          const fingerprint = createHash('sha256')
            .update(
              JSON.stringify([
                action,
                accountId,
                target.id,
                evidence,
                cfg.settings,
                action === 'unfollow' ? row?.followed_at : null,
              ]),
            )
            .digest('hex');
          const [existing] = await tx.execute(
            sql`select i.id from action_intents i left join outbound_actions o on o.intent_id=i.id where i.agent_id=${agentId} and i.action_type in ('x.follow','x.unfollow') and i.payload->>'accountId'=${accountId} and i.payload->>'targetId'=${target.id} and (
              i.review_status='pending' or o.status in ('queued','sending')
              or exists(select 1 from x_following_dispatch h where h.intent_id=i.id)
              or (${action}='follow' and i.action_type='x.follow' and o.status='failed'
                and o.completed_at > now() - interval '24 hours')
              or (i.review_status='rejected' and i.payload->>'fingerprint'=${fingerprint})
            ) limit 1`,
          );
          if (existing)
            return { status: 'Already reviewed, recently attempted, or awaiting action.' };
          if (
            action === 'follow' &&
            (await occupiedSlots(tx, agentId, accountId)) >= cfg.settings.cap
          )
            return { error: 'The following cap has been reached.' };
          const result = await authorizeAction(
            policy,
            {
              type: 'x.' + action,
              executionToken,
              recipients: ['x:' + target.id],
              idempotencyKey: 'following:' + runId + ':' + toolCallId,
              payload: {
                accountId,
                connectionId,
                targetId: target.id,
                username,
                reason,
                followedAt: row?.relationship_revision,
                evidence,
                fingerprint,
                pinned: cfg.settings.pins.includes(username),
              },
            },
            tx,
          );
          if (result.decision === 'allow') {
            const [intent] = await tx
              .select()
              .from(actionIntents)
              .where(eq(actionIntents.id, result.intentId));
            if (intent) await enqueueOutbound(tx, intent, policy.actor);
          }
          if (action === 'unfollow' && result.decision === 'needs-approval')
            await tx.execute(
              sql`update x_following set reviewed_at=now() where agent_id=${agentId} and account_id=${accountId} and target_id=${target.id}`,
            );
          return { status: result.decision, intentId: result.intentId };
        });
      },
    });
  }
  return available;
}
