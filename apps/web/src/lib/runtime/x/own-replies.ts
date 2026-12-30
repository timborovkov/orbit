import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import type { JobRecord } from '@/lib/queue/types';
import { type ArrivalKind, arrivalWindowMs, recordXArrival } from '@/lib/runtime/x/arrivals';
import { xFailure } from '@/lib/runtime/x/credits';
import { searchRecentXPosts, XSearchRequestError } from '@/lib/runtime/x/live';
import { recentXPublications } from '@/lib/runtime/x/mention-context';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { resolveXBearerToken } from '@/lib/runtime/x/settings';
import { compareSnowflake } from '@/lib/runtime/x/snowflake';
import type { XSearchPost } from '@/lib/runtime/x/types';
import { lockXWork, recordXPoll, xReadLimitResult } from '@/lib/runtime/x/work';
import { xReplyCredentials } from '@/lib/schema';

const pollInterval = 15 * 60_000;
const refs = z.array(z.object({ id: xPostId, type: z.string() }));
const entities = z.object({
  mentions: z.array(z.object({ id: xPostId.optional() })).optional(),
});

const defer = (ms = pollInterval) => ({ deferUntil: new Date(Date.now() + ms) });

type Connection = typeof xReplyCredentials.$inferSelect;
type Publication = Awaited<ReturnType<typeof recentXPublications>>[number];
interface Position {
  sinceId: string | null;
  untilId: string | null;
  highWaterId: string | null;
}

/** One search for what people wrote about the agent's recent posts, and where it got to. */
interface OwnPostCheck {
  enabled: (work: { repliesEnabled: boolean; quotesEnabled: boolean }) => boolean;
  posts: (publications: Publication[]) => Publication[];
  query: (posts: Publication[], username: string) => string;
  position: (connection: Connection) => Position;
  /** The columns that hold the position and how the check went. */
  columns: (result: string, position?: Position) => Partial<Connection>;
  /** What the check is about, for the administrator. */
  subject: string;
  /** How a post concerns one of the agent's own, or nothing when it does not. */
  relate: (
    post: XSearchPost,
    context: { texts: Map<string, string>; known: Map<string, XSearchPost>; account: Connection },
  ) => (Record<string, unknown> & { kind: ArrivalKind }) | undefined;
}

const references = (post: { raw: Record<string, unknown> }) =>
  refs.safeParse(post.raw.referenced_tweets).data ?? [];

async function availableWork(
  tx: Parameters<typeof lockXWork>[0],
  job: JobRecord,
  { enabled }: OwnPostCheck,
) {
  const work = await lockXWork(tx, job);
  return work &&
    !work.connection.revokedAt &&
    canAcceptBackgroundWork(work.agent.lifecycle) &&
    enabled(work)
    ? work
    : undefined;
}

/** X only accepts an API reply to a post that mentions the account or quotes one of its posts. */
export function xReplyRestriction(
  post: { raw: Record<string, unknown> },
  accountId: string | undefined,
) {
  const mentions = entities.safeParse(post.raw.entities).data?.mentions ?? [];
  return accountId &&
    (mentions.some(({ id }) => id === accountId) || post.raw.quotedAuthorId === accountId)
    ? null
    : 'X requires the original author to mention this account or quote one of its posts.';
}

/**
 * Comments deeper in the threads under the agent's own posts. One that names the account already
 * arrives with its mentions, so it is left out here instead of paid for twice.
 */
const replies: OwnPostCheck = {
  enabled: ({ repliesEnabled }) => repliesEnabled,
  posts: (publications) => publications.filter(({ root }) => root),
  query: (posts, username) =>
    `(${posts.map(({ id }) => `conversation_id:${id}`).join(' OR ')}) is:reply -@${username} -from:${username}`,
  position: (connection) => ({
    sinceId: connection.ownRepliesSinceId,
    untilId: connection.ownRepliesUntilId,
    highWaterId: connection.ownRepliesHighWaterId,
  }),
  columns: (result, position) => ({
    ownRepliesPolledAt: new Date(),
    ownRepliesPollResult: result,
    ...(position && {
      ownRepliesSinceId: position.sinceId,
      ownRepliesUntilId: position.untilId,
      ownRepliesHighWaterId: position.highWaterId,
    }),
  }),
  subject: 'replies to own posts',
  relate(post, { texts, known, account }) {
    const root = post.conversationId;
    const earlier = root ? texts.get(root) : undefined;
    const parent = references(post).find(({ type }) => type === 'replied_to')?.id;
    if (!root || !earlier || !parent) return;
    const parentPost = known.get(parent);
    return {
      kind: 'own-post-reply',
      threadParent: { id: root, author: account.username, text: earlier },
      ...(parentPost && parent !== root && parentPost.authorId
        ? {
            discoveryThread: {
              notes: [],
              posts: [
                {
                  id: root,
                  role: 'Root',
                  author: account.userId,
                  text: earlier.slice(0, 1000),
                },
                {
                  id: parent,
                  role: 'Parent',
                  author: parentPost.authorId,
                  text: parentPost.text.slice(0, 1000),
                },
              ],
            },
          }
        : {}),
    };
  },
};

/** X accepts queries of 512 characters, which is about eleven posts and the account's name. */
const quotedPosts = 10;

const quotes: OwnPostCheck = {
  enabled: ({ repliesEnabled, quotesEnabled }) => repliesEnabled && quotesEnabled,
  posts: (publications) =>
    publications.toSorted((a, b) => Number(b.root) - Number(a.root)).slice(0, quotedPosts),
  query: (posts, username) =>
    `(${posts.map(({ id }) => `quotes_of_tweet_id:${id}`).join(' OR ')}) -@${username} -from:${username}`,
  position: (connection) => ({
    sinceId: connection.quotesSinceId,
    untilId: connection.quotesUntilId,
    highWaterId: connection.quotesHighWaterId,
  }),
  columns: (result, position) => ({
    quotesPolledAt: new Date(),
    quotesPollResult: result,
    ...(position && {
      quotesSinceId: position.sinceId,
      quotesUntilId: position.untilId,
      quotesHighWaterId: position.highWaterId,
    }),
  }),
  subject: 'quotes of own posts',
  relate(post, { texts, account }) {
    const quoted = references(post).find(({ type }) => type === 'quoted')?.id;
    const text = quoted && texts.get(quoted);
    if (!text) return;
    return {
      kind: 'own-post-quote',
      discoveryThread: {
        notes: [],
        posts: [
          {
            id: quoted,
            role: 'Quoted original',
            author: account.userId,
            text: text.slice(0, 1000),
          },
        ],
      },
    };
  },
};

export const processXOwnReplies = (job: JobRecord, signal: AbortSignal) =>
  checkOwnPosts(replies, job, signal);
export const processXQuotes = (job: JobRecord, signal: AbortSignal) =>
  checkOwnPosts(quotes, job, signal);

async function checkOwnPosts(check: OwnPostCheck, job: JobRecord, signal: AbortSignal) {
  const snapshot = await db().transaction(async (tx) => {
    const work = await availableWork(tx, job, check);
    if (!work) return;
    const { connection } = work;
    const publications = await recentXPublications(
      tx,
      work.agent.id,
      connection.userId,
      new Date(Date.now() - arrivalWindowMs),
    );
    return { connection, posts: check.posts(publications) };
  });
  if (!snapshot?.posts.length) return defer();
  const { connection, posts } = snapshot;
  const start = check.position(connection);
  const token = resolveXBearerToken();
  let result: Awaited<ReturnType<typeof searchRecentXPosts>> | undefined;
  let failure: unknown;
  if (token) {
    try {
      result = await searchRecentXPosts(
        {
          query: check.query(posts, connection.username),
          sinceId: start.sinceId,
          untilId: start.untilId ?? undefined,
          startTime: new Date(Date.now() - arrivalWindowMs).toISOString(),
          maxResults: 25,
        },
        {
          token,
          fetch: xReader(connection.agentId),
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        },
      );
    } catch (error) {
      if (error instanceof XReadLimitError) {
        await recordXPoll(connection, check.columns(xReadLimitResult));
        return { deferUntil: error.renewsAt };
      }
      failure = error;
    }
    signal.throwIfAborted();
  }
  return db().transaction(async (tx) => {
    const work = await availableWork(tx, job, check);
    if (!work) return defer();
    const current = work.connection;
    const at = check.position(current);
    if (at.sinceId !== start.sinceId || at.untilId !== start.untilId) return defer();
    const record = (columns: Partial<Connection>) =>
      tx
        .update(xReplyCredentials)
        .set(columns)
        .where(
          and(
            eq(xReplyCredentials.agentId, connection.agentId),
            eq(xReplyCredentials.connectionId, connection.connectionId),
          ),
        );
    if (!result) {
      await record(
        check.columns(
          token
            ? xFailure(
                failure instanceof XSearchRequestError ? failure.status : undefined,
                `X recent search could not check ${check.subject}. Orbit will retry.`,
              )
            : `X recent search access is unavailable for ${check.subject}.`,
        ),
      );
      const retryAt = failure instanceof XSearchRequestError ? failure.retryAt : undefined;
      return { deferUntil: retryAt ?? defer().deferUntil };
    }
    const context = {
      texts: new Map(posts.map(({ id, text }) => [id, text])),
      known: new Map(result.posts.map((post) => [post.id, post])),
      account: current,
    };
    const oldestFirst = [...result.posts].sort((a, b) => compareSnowflake(a.id, b.id));
    await inOrder(oldestFirst, async (post) => {
      const author = post.authorId;
      const occurredAt = post.createdAt && new Date(post.createdAt);
      if (
        !author ||
        author === current.userId ||
        !xPostId.safeParse(post.id).success ||
        !xPostId.safeParse(author).success ||
        !occurredAt ||
        !Number.isFinite(occurredAt.getTime()) ||
        !post.text.trim()
      )
        return;
      const relation = check.relate(post, context);
      if (!relation) return;
      await recordXArrival(tx, {
        agentId: current.agentId,
        accountId: current.userId,
        providerEventId: post.id,
        authorId: author,
        authorUsername: post.authorUsername,
        authorName: post.authorName,
        providerCreatedAt: occurredAt,
        text: post.text.slice(0, 16000),
        threadId: post.conversationId,
        payload: {
          ...relation,
          connectionId: current.connectionId,
          replyRestriction:
            relation.kind === 'own-post-quote' ? null : xReplyRestriction(post, current.userId),
        },
      });
    });
    const highWaterId = at.highWaterId ?? result.posts.at(0)?.id ?? null;
    const oldest = result.posts.at(-1)?.id;
    const more = result.hasMore && xPostId.safeParse(oldest).success && oldest !== at.untilId;
    await record(
      check.columns(
        `${check.subject[0].toUpperCase()}${check.subject.slice(1)} checked.`,
        more
          ? { sinceId: at.sinceId, untilId: oldest ?? null, highWaterId }
          : { sinceId: highWaterId ?? at.sinceId, untilId: null, highWaterId: null },
      ),
    );
    return defer();
  });
}
