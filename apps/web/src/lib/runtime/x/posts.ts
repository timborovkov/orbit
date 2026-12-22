import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import {
  lockPeople,
  observedClaimedHandle,
  reconcilePeople,
  xEmailClaim,
} from '@/lib/runtime/people/identity';
import { xFailure } from '@/lib/runtime/x/credits';
import { mapXPage, searchRecentXPosts, setXPostFields, X_USER_FIELDS } from '@/lib/runtime/x/live';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReplyRestriction } from '@/lib/runtime/x/own-replies';
import { storedPostMedia } from '@/lib/runtime/x/post-media';
import { xReader } from '@/lib/runtime/x/reads';
import { legacyXReplyKey, X_REPLY_ACTION, xReplyKey } from '@/lib/runtime/x/reply-input';
import { resolveXBearerToken } from '@/lib/runtime/x/settings';
import { persistXPost } from '@/lib/runtime/x/source-events';
import { fetchXThreadContext, readXThreadContext } from '@/lib/runtime/x/thread-context';
import { X_PROVIDER, type XAuthorPayload, type XSearchPost } from '@/lib/runtime/x/types';
import type { xReplyCredentials } from '@/lib/schema';
import { actionIntents, sourceEvents, xReplyReviewOutcomes, xReplyReviews } from '@/lib/schema';

/** X could not or would not answer. The message is safe to show the agent. */
export class XReadError extends Error {}

type Connection = Pick<typeof xReplyCredentials.$inferSelect, 'userId' | 'connectionId'>;

export interface XPostReader {
  agentId: string;
  /** A test reads X but leaves no trace. */
  simulated: boolean;
  manualReview: boolean;
  connection?: Connection;
  signal: AbortSignal;
}

/** Public posts are read with the deployment's own access, or else with the agent's account. */
async function readToken(agentId: string) {
  const bearer = resolveXBearerToken();
  if (bearer) return bearer;
  const credential = await db().transaction((tx) => getXUserToken(tx, agentId));
  if (!credential.token) throw new XReadError('An administrator must connect or reconnect X.');
  return credential.token;
}

async function read(reader: XPostReader, token: string, url: URL) {
  const response = await xReader(reader.agentId)(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([reader.signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok)
    throw new XReadError(
      response.status === 404
        ? 'X did not find it.'
        : response.status === 429
          ? 'X allows no more requests right now. Try again later.'
          : xFailure(response.status, `X refused the request (HTTP ${response.status}).`),
    );
  return (await response.json()) as unknown;
}

/** Keep what the agent saw, so that a reply is bound to the real post and its author. */
export async function rememberXPosts(reader: XPostReader, posts: XSearchPost[], query?: string) {
  if (reader.simulated || !posts.length) return;
  await db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, reader.agentId))) return;
    const stored = await inOrder(posts, async (post) => {
      if (!post.authorId) return [];
      const source = await persistXPost(tx, {
        agentId: reader.agentId,
        providerEventId: post.id,
        threadId: post.conversationId,
        authorId: post.authorId,
        authorUsername: post.authorUsername,
        authorName: post.authorName,
        personClaim: post.authorUsername ? xEmailClaim(post.text) : null,
        providerCreatedAt: post.createdAt ? new Date(post.createdAt) : undefined,
        text: post.text.slice(0, 16000),
        payload: {
          kind: 'feed-post',
          accountId: reader.connection?.userId ?? null,
          connectionId: reader.connection?.connectionId ?? null,
          mediaContext: post.raw.mediaContext,
          discoveryThread: post.raw.discoveryThread,
          replyRestriction: xReplyRestriction(post, reader.connection?.userId),
          ...(query ? { discoveryQueries: [query] } : {}),
        },
      });
      return source?.personIdentityId ? [source] : [];
    });
    const recorded = stored.flat();
    if (!recorded.length) return;
    // A post can name its author's email address, or an email can name this X account.
    await lockPeople(tx);
    const handles = recorded.flatMap((source) => source.authorUsername?.toLowerCase() ?? []);
    if (
      recorded.some(({ personClaim }) => personClaim) ||
      (await observedClaimedHandle(tx, handles))
    )
      await reconcilePeople(tx);
  });
}

/** Posts the agent answered before, or whose answer still waits. */
async function answeredPosts({ agentId, connection }: XPostReader, posts: { id: string }[]) {
  if (!posts.length) return new Set<string>();
  const ids = posts.map(({ id }) => id);
  const keys = new Map(
    ids.flatMap((id) => [
      [xReplyKey(agentId, connection?.userId ?? null, id), id] as const,
      [legacyXReplyKey(agentId, id), id] as const,
    ]),
  );
  const [intents, reviews] = await Promise.all([
    db()
      .select({ key: actionIntents.idempotencyKey })
      .from(actionIntents)
      .where(
        and(
          eq(actionIntents.agentId, agentId),
          eq(actionIntents.actionType, X_REPLY_ACTION),
          inArray(actionIntents.idempotencyKey, [...keys.keys()]),
          inArray(actionIntents.decision, ['allow', 'needs-approval']),
        ),
      ),
    db()
      .select({ postId: xReplyReviews.postId })
      .from(xReplyReviews)
      .leftJoin(xReplyReviewOutcomes, eq(xReplyReviewOutcomes.reviewId, xReplyReviews.id))
      .where(
        and(
          eq(xReplyReviews.agentId, agentId),
          inArray(xReplyReviews.postId, ids),
          sql`coalesce(${xReplyReviewOutcomes.status}, 'posted') = 'posted'`,
        ),
      ),
  ]);
  return new Set([
    ...intents.map(({ key }) => keys.get(key)),
    ...reviews.map(({ postId }) => postId),
  ]);
}

export async function describeXPosts(reader: XPostReader, posts: XSearchPost[]) {
  const answered = await answeredPosts(reader, posts);
  return posts.map((post) => ({
    postId: post.id,
    conversationId: post.conversationId,
    author: { id: post.authorId, username: post.authorUsername, name: post.authorName },
    about: post.author?.description?.slice(0, 200) ?? undefined,
    followers: post.author?.followersCount ?? undefined,
    postedAt: post.createdAt,
    type: post.postType,
    text: post.text.slice(0, 2000),
    metrics: post.metrics,
    hasMedia: post.hasMedia || undefined,
    links: storedPostMedia.safeParse(post.raw.mediaContext).data?.destinations,
    quotes: readXThreadContext(post.raw.discoveryThread)?.posts,
    answered: answered.has(post.id) || undefined,
    // The administrator who posts by hand is not bound by the rule for automated replies.
    cannotReply:
      (!reader.manualReview && xReplyRestriction(post, reader.connection?.userId)) || undefined,
  }));
}

/** The newest post an earlier search with the same words found, so that X bills only new ones. */
async function lastFound(agentId: string, query: string, since: Date) {
  const [latest] = await db()
    .select({ id: sourceEvents.providerEventId })
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        gte(sourceEvents.providerCreatedAt, since),
        sql`${sourceEvents.payload}->'discoveryQueries' ? ${query}`,
      ),
    )
    .orderBy(desc(sourceEvents.providerCreatedAt))
    .limit(1);
  return latest?.id;
}

export async function searchXPosts(
  reader: XPostReader,
  input: {
    query: string;
    maxAgeHours: number;
    limit: number;
    includeSeen: boolean;
    /** Where the previous page began and ended: `<newest already known>:<oldest found>`. */
    cursor?: string;
  },
) {
  const since = new Date(Date.now() - input.maxAgeHours * 3600_000);
  const token = resolveXBearerToken();
  if (!token) throw new XReadError('X search is not set up on this deployment.');
  // The first page moved the newest known post, so the next ones keep its own starting point.
  const [known, untilId] = input.cursor?.split(':') ?? [];
  const sinceId = input.cursor
    ? known
    : input.includeSeen
      ? ''
      : ((await lastFound(reader.agentId, input.query, since)) ?? '');
  const page = await searchRecentXPosts(
    {
      query: input.query,
      sinceId,
      untilId,
      startTime: since.toISOString(),
      maxResults: input.limit,
    },
    {
      token,
      fetch: xReader(reader.agentId),
      signal: AbortSignal.any([reader.signal, AbortSignal.timeout(10_000)]),
    },
  );
  await rememberXPosts(reader, page.posts, input.query);
  const oldest = page.posts.at(-1)?.id;
  return {
    posts: page.posts,
    nextCursor: page.hasMore && oldest ? `${sinceId}:${oldest}` : undefined,
  };
}

export async function readXPost(reader: XPostReader, postId: string) {
  const token = await readToken(reader.agentId);
  const url = new URL('https://api.x.com/2/tweets');
  url.searchParams.set('ids', postId);
  setXPostFields(url);
  const [post] = mapXPage((await read(reader, token, url)) as Parameters<typeof mapXPage>[0]);
  if (!post) throw new XReadError('X did not return this post. It may be deleted or protected.');
  const thread = await fetchXThreadContext(post, token, xReader(reader.agentId), reader.signal);
  await rememberXPosts(reader, [post]);
  return { post, thread };
}

export async function readXProfile(reader: XPostReader, username: string, limit: number) {
  const token = await readToken(reader.agentId);
  const lookup = new URL(`https://api.x.com/2/users/by/username/${username}`);
  lookup.searchParams.set('user.fields', X_USER_FIELDS);
  const { data: user } = (await read(reader, token, lookup)) as { data?: XAuthorPayload };
  if (!user?.id) throw new XReadError('X does not know this account.');
  const timeline = new URL(`https://api.x.com/2/users/${user.id}/tweets`);
  timeline.searchParams.set('max_results', String(limit));
  setXPostFields(timeline, { authors: false, media: false });
  const posts = mapXPage(
    (await read(reader, token, timeline)) as Parameters<typeof mapXPage>[0],
  ).map((post) => ({ ...post, authorUsername: user.username, authorName: user.name }));
  await rememberXPosts(reader, posts);
  return { user, posts };
}
