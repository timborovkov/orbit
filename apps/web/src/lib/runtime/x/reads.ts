import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import { parseBudgets } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { agents, usageCounters, xReplyCredentials } from '@/lib/schema';

/** What is left of the agent's daily X reads does not cover a request. They renew at `renewsAt`. */
export class XReadLimitError extends Error {
  constructor(
    limit: number,
    readonly renewsAt: Date,
  ) {
    super(
      `Not enough is left of today's limit of ${limit} X reads. It renews at ${renewsAt.toISOString()}. Until then, work with what you already have.`,
    );
    this.name = 'XReadLimitError';
  }
}

/** What one post can bring along. X bills every expanded post, author and media item. */
const expandedItems: Record<string, number> = {
  'referenced_tweets.id': 2,
  'referenced_tweets.id.author_id': 2,
  'attachments.media_keys': 4,
};

/** The smallest page each endpoint accepts. */
function smallestPage(path: string) {
  if (path.endsWith('/tweets/search/recent')) return 10;
  return /\/(?:tweets|mentions)$/.test(path) ? 5 : 1;
}

/** The most items X can return for a request, which is what it could bill. */
function readBound(url: URL) {
  const each =
    1 +
    (url.searchParams.get('expansions') ?? '')
      .split(',')
      .filter(Boolean)
      .reduce((total, field) => total + (expandedItems[field] ?? 1), 0);
  const size = url.searchParams.get('max_results');
  const items = size ? Number(size) : (url.searchParams.get('ids')?.split(',').length ?? 1);
  return { each, items, paged: size !== null };
}

function billedItems(body: unknown) {
  if (!body || typeof body !== 'object') return 0;
  const { data, includes } = body as { data?: unknown; includes?: Record<string, unknown> };
  return [data, ...Object.values(includes ?? {})].reduce<number>(
    (total, value) => total + (Array.isArray(value) ? value.length : value ? 1 : 0),
    0,
  );
}

async function addReads(tx: Tx, agentId: string, day: string, reads: number) {
  if (!reads) return;
  await tx
    .insert(usageCounters)
    .values([
      { agentId, period: 'day', periodStart: day, xReads: reads },
      { agentId, period: 'month', periodStart: `${day.slice(0, 7)}-01`, xReads: reads },
    ])
    .onConflictDoUpdate({
      target: [usageCounters.agentId, usageCounters.period, usageCounters.periodStart],
      set: { xReads: sql`greatest(0, ${usageCounters.xReads} + ${reads})` },
    });
}

/** How many reads the agent has left today. The caller holds the agent's lock. */
async function remainingReads(tx: Tx, agentId: string, now: Date) {
  const day = now.toISOString().slice(0, 10);
  const [agent] = await tx
    .select({ budgets: agents.budgets, used: usageCounters.xReads })
    .from(agents)
    .leftJoin(
      usageCounters,
      and(
        eq(usageCounters.agentId, agents.id),
        eq(usageCounters.period, 'day'),
        eq(usageCounters.periodStart, day),
      ),
    )
    .where(eq(agents.id, agentId));
  if (!agent) throw new Error('Agent not found.');
  const limit = parseBudgets(agent.budgets).dailyXReads;
  return { day, limit, left: limit - (agent.used ?? 0) };
}

/**
 * Whether X turned the last call away because the API balance is empty. Every kind of work spends
 * the same balance, so one answer speaks for all of them. The caller holds the agent's lock.
 */
export async function recordXCredits(tx: Tx, agentId: string, response: { status: number }) {
  const { outOfCreditsAt } = xReplyCredentials;
  const empty = response.status === 402;
  const paid = response.status >= 200 && response.status < 300;
  if (empty || paid)
    await tx
      .update(xReplyCredentials)
      .set({ outOfCreditsAt: empty ? new Date() : null })
      .where(
        and(
          eq(xReplyCredentials.agentId, agentId),
          empty ? isNull(outOfCreditsAt) : isNotNull(outOfCreditsAt),
        ),
      );
}

/**
 * A `fetch` for the X API that keeps within the agent's daily reads. Every item X could return is
 * reserved before the request and the difference is given back once the answer is known, so
 * neither parallel work nor a crash can pass the limit. A page is made smaller when less is left.
 *
 * Pass `tx` when the caller already holds the agent's lock.
 */
export function xReader(agentId: string, tx?: Tx, fetchImpl: typeof fetch = fetch) {
  const locked = <T>(work: (store: Tx) => Promise<T>) =>
    tx
      ? work(tx)
      : db().transaction(async (store) => {
          await store
            .select({ id: agents.id })
            .from(agents)
            .where(eq(agents.id, agentId))
            .for('update');
          return work(store);
        });
  const read = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.x.com') return fetchImpl(input, init);
    if ((init?.method ?? 'GET') !== 'GET') {
      const written = await fetchImpl(input, init);
      await locked((store) => recordXCredits(store, agentId, written));
      return written;
    }
    const { each, items, paged } = readBound(url);
    const now = new Date();
    const reserved = await locked(async (store) => {
      const { day, limit, left } = await remainingReads(store, agentId, now);
      const size = Math.min(items, Math.floor(left / each));
      if (size < (paged ? Math.min(items, smallestPage(url.pathname)) : items))
        throw new XReadLimitError(
          limit,
          new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)),
        );
      await addReads(store, agentId, day, size * each);
      return { day, size, reads: size * each };
    });
    if (paged) url.searchParams.set('max_results', String(reserved.size));
    // A request that fails without an answer may still have been billed, so it keeps its reads.
    const response = await fetchImpl(url, init);
    const body: unknown = response.ok ? await response.clone().json() : null;
    await locked(async (store) => {
      await addReads(store, agentId, reserved.day, billedItems(body) - reserved.reads);
      await recordXCredits(store, agentId, response);
    });
    return response;
  };
  return Object.assign(read, fetchImpl);
}
