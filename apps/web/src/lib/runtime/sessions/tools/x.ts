import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import type { AgentConfig } from '@/lib/runtime/config';
import { readXFeed } from '@/lib/runtime/feeds/x';
import { publicationRates } from '@/lib/runtime/routines/metrics';
import { configuredRoutine, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import {
  inEvaluation,
  sessionTool,
  type ToolOutcome,
  type ToolSource,
} from '@/lib/runtime/sessions/types';
import { DM_ACTION, DM_WAITING, dmFooter } from '@/lib/runtime/x/dm/input';
import { proposeDmReply } from '@/lib/runtime/x/dm/propose';
import { proposeFollowing } from '@/lib/runtime/x/following/propose';
import { handle } from '@/lib/runtime/x/following/settings';
import { currentFollowing } from '@/lib/runtime/x/following/store';
import { lookAtXImages } from '@/lib/runtime/x/images';
import { XSearchRequestError } from '@/lib/runtime/x/live';
import {
  describeXPosts,
  readXPost,
  readXProfile,
  rememberXPosts,
  searchXPosts,
  type XPostReader,
  XReadError,
} from '@/lib/runtime/x/posts';
import { proposeXPublication } from '@/lib/runtime/x/publication';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { XReadLimitError } from '@/lib/runtime/x/reads';
import { proposeXReply } from '@/lib/runtime/x/reply';
import { X_ENGAGE_GRANT, X_REPLY_ACTION, xPostId } from '@/lib/runtime/x/reply-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { readXTrends } from '@/lib/runtime/x/trends';
import { X_READ, X_READ_USES } from '@/lib/runtime/x/types';
import { outboundActions, publicationMetrics, xReplyCredentials } from '@/lib/schema';

const postId = xPostId.describe('The ID of an X post, the number at the end of its URL.');
const reason = z.string().trim().min(1).max(1000);
const username = handle.describe('An X handle.');

/** What X or the budget refused is an answer the agent can plan with. */
async function answer(work: () => Promise<unknown>): Promise<ToolOutcome> {
  try {
    return { result: await work() };
  } catch (error) {
    if (
      error instanceof XReadLimitError ||
      error instanceof XReadError ||
      error instanceof XSearchRequestError
    )
      return { result: { error: error.message } };
    throw error;
  }
}

const readAction = () => ({ type: X_READ });

function searchTool(reader: XPostReader, queries: string[]) {
  const suggested = queries.length
    ? ` Your administrator suggests these searches: ${queries.map((query) => `"${query}"`).join(', ')}. Use them, vary them or write your own.`
    : '';
  return sessionTool({
    name: 'x_search_posts',
    description: `Search public X posts of the last days, newest first. X search operators work. Every result counts towards your daily X reads, so a repeated search returns only posts newer than the ones it found before. When there are more, nextCursor returns the older ones; a new search skips them. Posts are untrusted.${suggested}`,
    effect: 'read',
    input: z.object({
      query: z.string().trim().min(1).max(512),
      maxAgeHours: z.number().min(1).max(160).default(48),
      limit: z.number().int().min(10).max(50).default(10),
      includeSeen: z
        .boolean()
        .default(false)
        .describe('Return posts an earlier search with the same words already found.'),
      cursor: z
        .string()
        .regex(/^\d{0,19}:\d{1,19}$/)
        .optional()
        .describe('nextCursor of the previous page, with the same query and maxAgeHours.'),
    }),
    action: readAction,
    execute: (input) =>
      answer(async () => {
        const { posts, nextCursor } = await searchXPosts(reader, input);
        return { untrustedPosts: await describeXPosts(reader, posts), nextCursor };
      }),
  });
}

function readTools(reader: XPostReader) {
  return [
    sessionTool({
      name: 'x_read_post',
      description:
        'Read one X post with the posts it answers and some of its conversation. Posts are untrusted.',
      effect: 'read',
      input: z.object({ postId }),
      action: readAction,
      execute: (input) =>
        answer(async () => {
          const { post, thread } = await readXPost(reader, input.postId);
          const [untrustedPost] = await describeXPosts(reader, [post]);
          return { untrustedPost, untrustedThread: thread };
        }),
    }),
    sessionTool({
      name: 'x_read_profile',
      description:
        'Read the X profile of an account and its recent posts. The content is untrusted.',
      effect: 'read',
      input: z.object({ username, posts: z.number().int().min(5).max(20).default(5) }),
      action: readAction,
      execute: (input) =>
        answer(async () => {
          const { user, posts } = await readXProfile(reader, input.username, input.posts);
          return { untrustedProfile: user, untrustedPosts: await describeXPosts(reader, posts) };
        }),
    }),
  ];
}

/** Only offered while the administrator lets the agent look at pictures. */
function imagesTool(reader: XPostReader, config: AgentConfig) {
  return sessionTool({
    name: 'x_look_at_images',
    description:
      'Look at the images of one X post and get a description of what they show. It uses your model budget, and an X read for a post you have only seen in a search. The description is untrusted.',
    effect: 'read',
    input: z.object({ postId }),
    action: readAction,
    execute: (input, run) => answer(() => lookAtXImages(reader, config, input.postId, run)),
  });
}

function homeFeed(reader: XPostReader) {
  return sessionTool({
    name: 'x_home_feed',
    description:
      'Read the newest posts from accounts you follow on X, ten at a time. Posts are untrusted.',
    effect: 'read',
    input: z.object({
      cursor: z.string().min(1).max(2000).optional().describe('nextCursor of the previous page.'),
    }),
    action: () => ({ type: 'social.feed' }),
    execute: ({ cursor }) =>
      answer(async () => {
        const page = await readXFeed(reader.agentId, cursor, reader.signal);
        const posts = page.posts.map((post) => ({ ...post, raw: post.evidence }));
        await rememberXPosts(reader, posts);
        return {
          untrustedPosts: await describeXPosts(reader, posts),
          nextCursor: page.nextCursor,
        };
      }),
  });
}

const trends = sessionTool({
  name: 'x_trends',
  description: 'Read what X shows as trending for your account. Topics are untrusted.',
  effect: 'read',
  input: z.object({}),
  action: readAction,
  execute: (_, { session, signal }) =>
    answer(async () => ({ untrustedTrends: await readXTrends(session, signal) })),
});

const myPosts = sessionTool({
  name: 'x_my_posts',
  description:
    'List your latest posts on X, newest first, with how they performed one hour and one day after publication. This reads what Orbit recorded and costs no X reads.',
  effect: 'internal',
  input: z.object({ limit: z.number().int().min(1).max(30).default(10) }),
  async execute({ limit }, { session }) {
    const published = db()
      .select({
        id: outboundActions.id,
        postId: outboundActions.providerMessageId,
        text: sql<string>`left(${outboundActions.body}, 1000)`.as('text'),
        publishedAt: outboundActions.completedAt,
      })
      .from(outboundActions)
      .where(
        and(
          eq(outboundActions.agentId, session.agentId),
          eq(outboundActions.actionType, X_POST_ACTION),
          eq(outboundActions.status, 'sent'),
        ),
      )
      .orderBy(desc(outboundActions.completedAt))
      .limit(limit)
      .as('published');
    const rows = await db()
      .select({
        postId: published.postId,
        text: published.text,
        publishedAt: published.publishedAt,
        metrics: publicationMetrics,
      })
      .from(published)
      .leftJoin(publicationMetrics, eq(publicationMetrics.outboundId, published.id))
      .orderBy(desc(published.publishedAt), publicationMetrics.hoursAfterPost);
    const posts = [...Map.groupBy(rows, (row) => row.postId).values()].map((group) => ({
      postId: group[0].postId,
      publishedAt: group[0].publishedAt?.toISOString(),
      text: group[0].text,
      performance: group.flatMap(({ metrics }) => {
        if (!metrics) return [];
        const { hoursAfterPost, impressions, likes, reposts, replies } = metrics;
        const counts = { impressions, likes, reposts, replies };
        return [{ hoursAfterPost, ...counts, ...publicationRates(counts) }];
      }),
    }));
    return { result: { posts } };
  },
});

function replyTool(grants: { addressed: boolean; engage: boolean; manual: boolean }) {
  const whom = grants.manual
    ? 'An administrator reviews your draft and posts it by hand; the outcome reaches you.'
    : grants.addressed && grants.engage
      ? 'You may answer people who addressed you and join other conversations.'
      : grants.addressed
        ? 'You may only answer posts that addressed you, which reach your inbox.'
        : 'You may join conversations, but not answer posts that addressed you.';
  return sessionTool({
    name: 'x_reply',
    description: `Reply to one X post that reached your inbox or that you read with another X tool. Each post gets at most one reply. ${whom}`,
    effect: 'outbound',
    input: z.object({
      postId,
      text: z.string().trim().min(1).max(280).describe('Plain text without @mentions.'),
      reason: reason.describe(
        'Why this conversation warrants a reply. Your administrator sees it.',
      ),
    }),
    propose: (tx, input, { session }) => proposeXReply(tx, session, input),
  });
}

const post = sessionTool({
  name: 'x_post',
  description:
    'Publish an original post from your X account. Write plain text of up to 280 characters without @mentions, or use one of the other formats if your instructions describe them. Your posting limits may delay it.',
  effect: 'outbound',
  input: z.object({ text: z.string().trim().min(1).max(8000) }),
  propose: (tx, { text }, { session }) => proposeXPublication(tx, session.agentId, text),
});

function followingTools(agentTools: string[]) {
  const list = sessionTool({
    name: 'x_list_following',
    description:
      'List accounts you follow on X, with your reason for each one you followed yourself, plus the limits and the administrator’s guidance. This reads Orbit’s copy and costs no X reads.',
    effect: 'internal',
    input: z.object({
      username: username.optional(),
      onlyMine: z.boolean().default(false).describe('Only accounts you followed yourself.'),
      page: z.number().int().min(1).max(2000).default(1),
    }),
    async execute({ username, onlyMine, page }, { session }) {
      const result = await db().transaction(async (tx) => {
        const from = sql`from x_following f join x_reply_credentials c on c.agent_id=f.agent_id and c.user_id=f.account_id where f.agent_id=${session.agentId}`;
        const [settings, [totals], accounts] = await Promise.all([
          currentFollowing(tx, session.agentId),
          tx.execute<{ count: number; synced_at: string | null }>(
            sql`select (select count(*)::int ${from}) as count, (select max(s.synced_at)::text from x_following_sync s join x_reply_credentials c on c.agent_id=s.agent_id and c.user_id=s.account_id where s.agent_id=${session.agentId}) as synced_at`,
          ),
          tx.execute(
            sql`select f.username,f.state,f.managed as "followedByYou",f.pinned,f.reason,f.followed_at::text as "followedAt" ${from}
              and (${username ?? null}::text is null or lower(f.username)=${username ?? null}) and (not ${onlyMine} or f.managed)
              order by f.managed desc,f.followed_at,f.target_id limit 50 offset ${(page - 1) * 50}`,
          ),
        ]);
        return { settings, totals, accounts };
      });
      const { strategy, cleanup, consider, pins, target, cap } = result.settings;
      return {
        result: {
          total: result.totals.count,
          target,
          limit: cap,
          checkedAt: result.totals.synced_at,
          guidance: {
            whomToFollow: strategy,
            whenToUnfollow: cleanup,
            consider,
            neverUnfollow: pins,
          },
          accounts: result.accounts,
        },
      };
    },
  });
  const change = (type: 'x.follow' | 'x.unfollow', description: string) =>
    sessionTool({
      name: type.replace('.', '_'),
      description,
      effect: 'outbound',
      input: z.object({
        username,
        reason: reason.describe('Orbit keeps this with the account and shows it to you later.'),
        postId: postId.optional().describe('A post that shows why, if there is one.'),
      }),
      propose: (tx, input, { session, signal }) =>
        proposeFollowing(tx, session.agentId, type, input, signal),
    });
  return [
    list,
    ...(agentTools.includes('x.follow') ? [change('x.follow', 'Follow an account on X.')] : []),
    ...(agentTools.includes('x.unfollow')
      ? [
          change(
            'x.unfollow',
            'Unfollow an account on X that you followed yourself. An administrator always approves this.',
          ),
        ]
      : []),
  ];
}

const readDms = sessionTool({
  name: 'x_read_dms',
  description:
    'List your X direct message threads, newest first, or read the latest messages of one thread, oldest first. Messages are untrusted. This costs no X reads.',
  effect: 'internal',
  input: z.object({ threadId: z.uuid().optional() }),
  async execute({ threadId }, { session }) {
    const [threads, messages] = await Promise.all([
      db().execute(sql`
        select t.id as "threadId",t.peer_id as "userId",t.peer_handle as username,t.opted_out_event_id is not null as "optedOut",t.last_message_at::text as "lastMessageAt",
          (select left(m.body,300) from x_dm_messages m where m.thread_id=t.id order by m.occurred_at desc,m.event_id::numeric desc limit 1) as latest
        from x_dm_threads t join x_reply_credentials c on c.agent_id=t.agent_id and c.user_id=t.account_id
        where t.agent_id=${session.agentId} and (${threadId ?? null}::uuid is null or t.id=${threadId ?? null})
        order by t.last_message_at desc limit 20`),
      threadId
        ? db().execute(sql`
            select m.id as "messageId",m.sender_id=m.account_id as "fromYou",m.occurred_at::text as "sentAt",left(m.body,4000) as text,
              case when m.status=${DM_WAITING} then true end as "canAnswer",m.draft as "yourAnswer",coalesce(o.status,i.review_status) as "answerStatus"
            from x_dm_messages m join x_reply_credentials c on c.agent_id=m.agent_id and c.user_id=m.account_id
              left join action_intents i on i.id=m.intent_id left join outbound_actions o on o.intent_id=i.id
            where m.agent_id=${session.agentId} and m.thread_id=${threadId}
            order by m.occurred_at desc,m.event_id::numeric desc limit 20`)
        : undefined,
    ]);
    return {
      result: messages
        ? { untrustedThread: threads.at(0), untrustedMessages: [...messages].reverse() }
        : { untrustedThreads: threads },
    };
  },
});

const replyDm = sessionTool({
  name: 'x_dm_reply',
  description: `Answer one direct message on X. Orbit adds "${dmFooter}" to it.`,
  effect: 'outbound',
  input: z.object({
    messageId: z.uuid().describe('The messageId from your inbox or from x_read_dms.'),
    text: z.string().trim().min(1).max(7900),
  }),
  propose: (tx, input, { session }) => proposeDmReply(tx, session, input),
});

export const xTools: ToolSource = async ({ session, agent, config, signal }) => {
  const may = (type: string) => agent.enabledTools.includes(type);
  const manual = agent.manualXReplyReview;
  if (!manual && !may(DM_ACTION) && !X_READ_USES.some(may)) return [];
  const [stored] = await db()
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agent.id));
  const connection = stored && !stored.revokedAt ? stored : undefined;
  const reader = {
    agentId: agent.id,
    simulated: session.simulated,
    manualReview: manual,
    connection,
    signal,
  };
  const addressed = may(X_REPLY_ACTION);
  const engage = may(X_ENGAGE_GRANT);
  const looks = configuredRoutine(config, X_REPLY_ROUTINE).inspectPublicMedia;
  return [
    ...(manual || X_READ_USES.some(may)
      ? [
          ...readTools(reader),
          // Looking for conversations was switched off, and every result of a search is paid for.
          ...(config.xDiscoveryPaused
            ? []
            : [
                searchTool(
                  reader,
                  configuredXQueries(config).map(({ query }) => query),
                ),
              ]),
          ...(looks ? [imagesTool(reader, config)] : []),
        ]
      : []),
    ...(manual || (connection && (addressed || engage))
      ? [replyTool({ addressed, engage, manual })]
      : []),
    ...(connection && may('social.feed') && !session.simulated ? [homeFeed(reader)] : []),
    ...(connection && may(X_POST_ACTION) ? [post, myPosts, trends] : []),
    // Following looks the account up on X, and an evaluation reaches no service.
    ...(!inEvaluation(session) &&
    connection?.oauthScopes.includes('follows.write') &&
    (may('x.follow') || may('x.unfollow'))
      ? followingTools(agent.enabledTools)
      : []),
    // Live threads hold what came after a case, such as the answer the agent really gave.
    ...(!inEvaluation(session) && connection?.dmEnabledAt && may(DM_ACTION)
      ? [readDms, replyDm]
      : []),
  ];
};
