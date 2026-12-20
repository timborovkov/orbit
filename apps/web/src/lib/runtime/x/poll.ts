import { and, asc, desc, eq, isNull, ne, or, sql } from 'drizzle-orm';

import { parseBudgets } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { admitChannelEvent, persistChannelEvent } from '@/lib/runtime/channels/ingest';
import { type AgentConfig, configSchema, discoveryQueries } from '@/lib/runtime/config';
import {
  lockPeople,
  observedClaimedHandle,
  reconcilePeople,
  xEmailClaim,
} from '@/lib/runtime/people/identity';
import {
  configuredRoutine,
  X_DISCOVERY_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { createXSearchAdapter } from '@/lib/runtime/x/adapter';
import {
  clampDiscoveryMaxPosts,
  X_DISCOVERY_PAGES_PER_QUERY,
} from '@/lib/runtime/x/discovery-cost';
import {
  applyDiscoveryFilters,
  type DiscoveryFilterOutcome,
  normalizeDiscoveryFilters,
} from '@/lib/runtime/x/discovery-filters';
import { formatFilterSkipReason } from '@/lib/runtime/x/discovery-filters/engine';
import { loadRecentlyEngagedAuthorIds } from '@/lib/runtime/x/discovery-filters/server';
import {
  snapshotFromSearchPost,
  snapshotFromSourceEvent,
} from '@/lib/runtime/x/discovery-filters/snapshot';
import type { DiscoveryFilters } from '@/lib/runtime/x/discovery-filters/types';
import { compareSnowflake } from '@/lib/runtime/x/fixture';
import { attachXAuthor } from '@/lib/runtime/x/live';
import { capDiscoveryPosts, scoreDiscoveryRelevance } from '@/lib/runtime/x/relevance-prefilter';
import { xPostId } from '@/lib/runtime/x/reply-input';
import {
  configuredXQueries,
  evaluateXQueryMatch,
  matchedXQueries,
  xQueryRequest,
  type XSearchQuery,
} from '@/lib/runtime/x/search-query';
import { mergeSearchWindow } from '@/lib/runtime/x/search-window';
import { readXThreadContext } from '@/lib/runtime/x/thread-context';
import {
  X_DISCOVERY_ACTOR,
  X_DISCOVERY_POLL_INTERVAL_MS,
  X_DISCOVERY_POLL_JOB,
  X_PROVIDER,
  type XAuthorPayload,
  type XSearchAdapter,
  type XSearchPost,
} from '@/lib/runtime/x/types';
import {
  agentActivityEvents,
  agents,
  configurations,
  discoveryCursors,
  jobs,
  sourceEvents,
  usageCounters,
} from '@/lib/schema';

/** Cursor status while saved events wait for a run slot; `lastPolledAt` stays at the last search. */
const WAITING_CAPACITY = 'waiting_capacity';
/** Saved events are refused by a run budget, so new posts could not be evaluated either. */
const WAITING_BUDGET = 'waiting_budget';
/** The model is rate-limited, so new posts would wait unread. */
const WAITING_MODEL = 'waiting_model';
/** Today's X discovery reads reached the agent's daily cap. */
const X_READ_CAP = 'x_read_cap';

function utcDay(now: Date) {
  return now.toISOString().slice(0, 10);
}

async function readTodayXReads(tx: Tx, agentId: string, now: Date) {
  const [row] = await tx
    .select({ xReads: usageCounters.xReads })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.agentId, agentId),
        eq(usageCounters.period, 'day'),
        eq(usageCounters.periodStart, utcDay(now)),
      ),
    );
  return row?.xReads ?? 0;
}

/** X bills each returned post, author and media item, even when the poll is superseded. */
async function recordXReads(tx: Tx, agentId: string, now: Date, xReads: number) {
  if (xReads <= 0) return;
  const day = utcDay(now);
  await tx
    .insert(usageCounters)
    .values([
      { agentId, period: 'day', periodStart: day, xReads },
      { agentId, period: 'month', periodStart: `${day.slice(0, 7)}-01`, xReads },
    ])
    .onConflictDoUpdate({
      target: [usageCounters.agentId, usageCounters.period, usageCounters.periodStart],
      set: { xReads: sql`${usageCounters.xReads} + ${xReads}` },
    });
}

export interface DiscoveryPollOptions {
  adapter?: XSearchAdapter;
  pollIntervalMs?: number;
  now?: Date;
  /** When true, evaluate newly inserted events via admitRun (shadow proposals). */
  evaluate?: boolean;
  /** Claimed job id — used so resume races can coordinate with this claim. */
  jobId?: string;
}

export interface DiscoveryPollResult {
  status: string;
  inserted: number;
  evaluated: number;
  /** Unevaluated source events still waiting for capacity. */
  pending: number;
  sinceId: string | null;
  /** When set, the worker should defer the same job until this time. */
  deferUntil?: Date;
  error?: string;
}

function readConfig(raw: unknown): AgentConfig {
  return configSchema.parse(raw);
}

export function formatDiscoveryInput(post: XSearchPost): string {
  const author = post.authorUsername
    ? `@${post.authorUsername}`
    : post.authorId
      ? `id:${post.authorId}`
      : 'unknown';
  return `X discovery post ${post.id} by ${author}:\n${post.text}`;
}

function discoveryPollIdempotencyKey(agentId: string): string {
  return `x.discovery.poll:${agentId}`;
}

function mapJob(row: typeof jobs.$inferSelect): JobRecord {
  return {
    id: row.id,
    type: row.type,
    payload: row.payload,
    status: row.status as JobRecord['status'],
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    availableAt: row.availableAt,
    claimedAt: row.claimedAt,
    claimExpiresAt: row.claimExpiresAt,
    claimedBy: row.claimedBy,
    finishedAt: row.finishedAt,
    lastError: row.lastError,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Ensure a durable recurring poll job exists for the agent. Clears a terminal
 * job's idempotency key so resume/config-save can start a fresh poller.
 *
 * Pending jobs are reused. The in-flight claim is reused only when `claimJobId`
 * matches — a concurrent resume detaches the key from that claim and enqueues a
 * replacement so the resumed agent is never left without a poller.
 */
export async function ensureDiscoveryPollJob(
  agentId: string,
  store: Tx | ReturnType<typeof db> = db(),
  availableAt = new Date(),
  claimJobId?: string,
): Promise<JobRecord> {
  const key = discoveryPollIdempotencyKey(agentId);
  const existing = (
    await store.select().from(jobs).where(eq(jobs.idempotencyKey, key)).limit(1)
  ).at(0);
  if (existing?.status === 'pending') return mapJob(existing);
  if (existing?.status === 'claimed' && claimJobId && existing.id === claimJobId) {
    return mapJob(existing);
  }
  if (existing) {
    // Terminal rows, or a foreign/in-flight claim during resume: free the key.
    await store.update(jobs).set({ idempotencyKey: null }).where(eq(jobs.id, existing.id));
  }
  return enqueueJob(store, {
    type: X_DISCOVERY_POLL_JOB,
    payload: { agentId },
    idempotencyKey: key,
    availableAt,
    maxAttempts: 20,
  });
}

async function upsertCursor(
  tx: Tx,
  agentId: string,
  values: {
    sinceId: string | null;
    untilId?: string | null;
    highWaterId?: string | null;
    lastStatus: string;
    lastError: string | null;
    lastPolledAt: Date;
  },
) {
  const now = new Date();
  await tx
    .insert(discoveryCursors)
    .values({
      agentId,
      provider: X_PROVIDER,
      untilId: values.untilId,
      highWaterId: values.highWaterId,
      sinceId: values.sinceId,
      lastStatus: values.lastStatus,
      lastError: values.lastError,
      lastPolledAt: values.lastPolledAt,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [discoveryCursors.agentId, discoveryCursors.provider],
      set: {
        untilId: values.untilId,
        highWaterId: values.highWaterId,
        sinceId: values.sinceId,
        lastStatus: values.lastStatus,
        lastError: values.lastError,
        lastPolledAt: values.lastPolledAt,
        updatedAt: now,
      },
    });
}

/** One lookup for the authors of the posts the agent will evaluate. */
async function attachSelectedAuthors(
  posts: XSearchPost[],
  adapter: XSearchAdapter,
  signal?: AbortSignal,
) {
  const ids = [...new Set(posts.flatMap((post) => (post.authorId ? [post.authorId] : [])))];
  if (!ids.length || !adapter.lookupUsers) return 0;
  // The posts are already paid for; evaluate them by author id if the lookup fails.
  const users = await adapter
    .lookupUsers(ids, signal)
    .catch(() => new Map<string, XAuthorPayload>());
  for (const post of posts) {
    const author = post.authorId ? users.get(post.authorId) : undefined;
    if (author) attachXAuthor(post, author);
  }
  return users.size;
}

/** Limit concurrent provider reads to four replies (two GETs each). */
async function enrichDiscoveryReplies(
  replies: XSearchPost[],
  adapter: XSearchAdapter,
  signal?: AbortSignal,
  onReads?: (count: number) => void,
): Promise<void> {
  if (!replies.length) return;
  await Promise.all(
    replies.slice(0, 4).map(async (post) => {
      const quote = readXThreadContext(post.raw.discoveryThread);
      const thread = (await adapter.threadContext?.(post, signal, onReads)) ?? {
        notes: ['Thread context unavailable.'],
        posts: [],
      };
      post.raw.discoveryThread = quote
        ? {
            posts: [...quote.posts, ...thread.posts].slice(0, 6),
            notes: [...quote.notes, ...thread.notes].slice(0, 4),
          }
        : thread;
    }),
  );
  return enrichDiscoveryReplies(replies.slice(4), adapter, signal, onReads);
}

async function persistPosts(
  tx: Tx,
  agentId: string,
  posts: XSearchPost[],
  options: {
    admissionStatus?: 'pending' | 'rejected';
    admissionReason?: string | null;
  } = {},
): Promise<(typeof sourceEvents.$inferSelect)[]> {
  if (!posts.length) return [];
  const rows = await Promise.all(
    posts.map((post) =>
      persistChannelEvent(tx, {
        agentId,
        provider: X_PROVIDER,
        providerEventId: post.id,
        threadId: post.conversationId,
        payload: post.raw,
        text: post.text,
        authorId: post.authorId ?? null,
        authorUsername: post.authorUsername ?? null,
        authorName: post.authorName ?? null,
        personClaim: post.authorId && post.authorUsername ? xEmailClaim(post.text) : null,
        providerCreatedAt: post.createdAt ? new Date(post.createdAt) : null,
        ...(options.admissionStatus
          ? {
              admissionStatus: options.admissionStatus,
              admissionReason: options.admissionReason ?? null,
            }
          : {}),
      }),
    ),
  );
  const inserted = rows.flatMap((row) => row ?? []);
  const handles = [
    ...new Set(
      inserted.flatMap(({ authorUsername, personIdentityId }) =>
        authorUsername && personIdentityId ? [authorUsername.toLowerCase()] : [],
      ),
    ),
  ];
  if (handles.length) await lockPeople(tx);
  if (
    inserted.some(({ personIdentityId, personClaim }) => personIdentityId && personClaim) ||
    (await observedClaimedHandle(tx, handles))
  ) {
    await reconcilePeople(tx);
  }
  return inserted;
}

async function recordFilterSkips(
  tx: Tx,
  agentId: string,
  skipped: { label: string; reason: string | null }[],
) {
  if (!skipped.length) return;
  const sample = skipped
    .slice(0, 5)
    .map((entry) => `${entry.label}: ${entry.reason}`)
    .join(' · ');
  await tx.insert(agentActivityEvents).values({
    agentId,
    kind: 'discovery.filter_skip',
    summary: `Skipped ${skipped.length} X post${skipped.length === 1 ? '' : 's'} by discovery filters.`,
    detail: sample,
  });
}

async function persistFilteredOutPosts(
  tx: Tx,
  agentId: string,
  rejected: DiscoveryFilterOutcome[],
) {
  await Promise.all(
    rejected.map((outcome) =>
      persistPosts(tx, agentId, [outcome.post], {
        admissionStatus: 'rejected',
        admissionReason: outcome.skipReason,
      }),
    ),
  );
  await recordFilterSkips(
    tx,
    agentId,
    rejected.map((outcome) => ({
      label: outcome.post.authorUsername ? `@${outcome.post.authorUsername}` : outcome.post.id,
      reason: outcome.skipReason,
    })),
  );
}

/**
 * Posts deferred by capacity/budget are admitted on later polls. Re-check them
 * against the current filters so age, saved rules and new engagement still gate
 * paid evaluation.
 */
async function rejectPendingEventsByFilters(
  tx: Tx,
  agentId: string,
  events: (typeof sourceEvents.$inferSelect)[],
  filters: DiscoveryFilters,
  queries: XSearchQuery[],
  now: Date,
) {
  if (!events.length) return events;
  const engaged = filters.skipRecentlyEngagedAuthors
    ? await loadRecentlyEngagedAuthorIds(
        tx,
        agentId,
        events.flatMap((event) => (event.authorId ? [event.authorId] : [])),
        filters.recentlyEngagedWithinHours,
        now,
      )
    : new Set<string>();
  const kept: typeof events = [];
  const rejected: { event: (typeof events)[number]; reason: string }[] = [];
  for (const event of events) {
    const snapshot = snapshotFromSourceEvent(event);
    if (filters.skipRecentlyEngagedAuthors && event.authorId) {
      snapshot.authorRecentlyEngaged = engaged.has(event.authorId);
    }
    const decision = evaluateXQueryMatch(
      snapshot,
      filters,
      matchedXQueries(event.payload, queries),
      now,
    );
    if (decision.pass) kept.push(event);
    else rejected.push({ event, reason: formatFilterSkipReason(decision.reasons) });
  }
  await Promise.all(
    rejected.map(({ event, reason }) =>
      tx
        .update(sourceEvents)
        .set({ admissionStatus: 'rejected', admissionReason: reason })
        .where(eq(sourceEvents.id, event.id)),
    ),
  );
  await recordFilterSkips(
    tx,
    agentId,
    rejected.map(({ event, reason }) => ({
      label: event.authorUsername ? `@${event.authorUsername}` : event.providerEventId,
      reason,
    })),
  );
  return kept;
}

async function listUnevaluatedEvents(tx: Tx, agentId: string) {
  return tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        isNull(sourceEvents.accountId),
        // Feed selections share the post deduplication key, but their channel job owns admission.
        sql`${sourceEvents.payload}->>'kind' IS DISTINCT FROM 'feed-post'`,
        isNull(sourceEvents.runId),
        or(isNull(sourceEvents.admissionStatus), ne(sourceEvents.admissionStatus, 'rejected')),
      ),
    )
    .orderBy(asc(sourceEvents.ingestedAt), asc(sourceEvents.providerEventId));
}

/**
 * Under the agent row lock: if the agent can still run discovery, keep polling
 * via deferUntil — covering pause→resume while this claim was in flight.
 * When resume already replaced our idempotency key, complete this claim and let
 * the replacement pending job own the loop.
 */
async function resolvePollContinuation(
  tx: Tx,
  agentId: string,
  result: DiscoveryPollResult,
  nextPoll: Date,
  jobId?: string,
): Promise<DiscoveryPollResult> {
  const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(0);
  if (!agent || !canAcceptBackgroundWork(agent.lifecycle)) {
    return { ...result, deferUntil: undefined };
  }
  const version = (
    await tx
      .select()
      .from(configurations)
      .where(activeConfiguration(agentId))
      .orderBy(desc(configurations.version))
      .limit(1)
  ).at(0);
  const config = version ? readConfig(version.config) : null;
  if (!config || config.xDiscoveryPaused || !discoveryQueries(config).length) {
    return { ...result, deferUntil: undefined };
  }

  const key = discoveryPollIdempotencyKey(agentId);
  await ensureDiscoveryPollJob(agentId, tx, nextPoll, jobId);
  if (jobId) {
    const claim = (await tx.select().from(jobs).where(eq(jobs.id, jobId)).limit(1)).at(0);
    // Resume detached our key onto a fresh pending job — finish this claim.
    if (claim?.idempotencyKey !== key) {
      return { ...result, deferUntil: undefined };
    }
  }
  return { ...result, deferUntil: result.deferUntil ?? nextPoll };
}

/**
 * Poll one agent's configured X search query in shadow mode.
 * Persists and deduplicates source events before any evaluation.
 * Unevaluated events (`run_id IS NULL`) are retried when capacity opens. Those
 * retries never search: X bills every returned post, so searches keep the
 * configured interval however often the backlog is retried.
 */
export async function processDiscoveryPoll(
  job: Pick<JobRecord, 'payload'> & { id?: string },
  signal?: AbortSignal,
  options: DiscoveryPollOptions = {},
): Promise<DiscoveryPollResult> {
  const agentId = typeof job.payload.agentId === 'string' ? job.payload.agentId : null;
  if (!agentId) throw new Error('x.discovery.poll payload missing agentId');

  const adapter = options.adapter ?? createXSearchAdapter();
  const pollIntervalMs = options.pollIntervalMs ?? X_DISCOVERY_POLL_INTERVAL_MS;
  const evaluate = options.evaluate !== false;
  const now = options.now ?? new Date();
  let nextPoll = new Date(now.getTime() + pollIntervalMs);
  const capacityRetry = new Date(now.getTime() + Math.min(pollIntervalMs, 5_000));
  const jobId = options.jobId ?? job.id;

  const prep = await db().transaction(async (tx) => {
    const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(
      0,
    );
    if (!agent) {
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          emptyResult('agent_missing'),
          nextPoll,
          jobId,
        ),
      };
    }

    const lifecycle = agent.lifecycle;
    if (!canAcceptBackgroundWork(lifecycle)) {
      const cursor = await readCursor(tx, agentId);
      await upsertCursor(tx, agentId, {
        sinceId: cursor?.sinceId ?? null,
        lastStatus: `skipped_${lifecycle}`,
        lastError: null,
        lastPolledAt: now,
      });
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          emptyResult(`skipped_${lifecycle}`, cursor?.sinceId),
          nextPoll,
          jobId,
        ),
      };
    }

    const version = (
      await tx
        .select()
        .from(configurations)
        .where(activeConfiguration(agentId))
        .orderBy(desc(configurations.version))
        .limit(1)
    ).at(0);
    if (!version) {
      await upsertCursor(tx, agentId, {
        sinceId: null,
        lastStatus: 'missing_config',
        lastError: 'No configuration version found.',
        lastPolledAt: now,
      });
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          emptyResult('missing_config'),
          nextPoll,
          jobId,
        ),
      };
    }

    const config = readConfig(version.config);
    const intervalMinutes = configuredRoutine(config, X_DISCOVERY_ROUTINE).intervalMinutes;
    if (options.pollIntervalMs === undefined && intervalMinutes)
      nextPoll = new Date(now.getTime() + intervalMinutes * 60_000);
    const queries = discoveryQueries(config);
    if (!queries.length) {
      const cursor = await readCursor(tx, agentId);
      await upsertCursor(tx, agentId, {
        sinceId: cursor?.sinceId ?? null,
        lastStatus: 'no_query',
        lastError: null,
        lastPolledAt: now,
      });
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          emptyResult('no_query', cursor?.sinceId),
          nextPoll,
          jobId,
        ),
      };
    }

    if (config.xDiscoveryPaused) {
      const cursor = await readCursor(tx, agentId);
      await upsertCursor(tx, agentId, {
        sinceId: cursor?.sinceId ?? null,
        lastStatus: 'paused',
        lastError: null,
        lastPolledAt: now,
      });
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          emptyResult('paused', cursor?.sinceId),
          nextPoll,
          jobId,
        ),
      };
    }

    const availability = adapter.availability();
    if (!availability.available) {
      const cursor = await readCursor(tx, agentId);
      await upsertCursor(tx, agentId, {
        sinceId: cursor?.sinceId ?? null,
        lastStatus: 'unavailable',
        lastError: availability.reason,
        lastPolledAt: now,
      });
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          {
            ...emptyResult('unavailable', cursor?.sinceId),
            deferUntil: nextPoll,
            error: availability.reason,
          },
          nextPoll,
          jobId,
        ),
      };
    }

    const cursor = await readCursor(tx, agentId);
    const backlog = evaluate
      ? await admitPendingEvents(tx, agent, version.id, config, options.now ?? new Date())
      : emptyAdmission;
    const searchDue = new Date(
      (cursor?.lastPolledAt?.getTime() ?? 0) + (nextPoll.getTime() - now.getTime()),
    );
    // A capacity retry that clears the backlog early still waits for the next search.
    const early = cursor?.lastStatus === WAITING_CAPACITY && now < searchDue;
    // X bills every post it returns: don't buy posts the agent cannot evaluate yet.
    const xReadCap = parseBudgets(agent.budgets).dailyXReads;
    const held = backlog.budgetBlocked
      ? { status: WAITING_BUDGET, reason: backlog.budgetBlocked, until: nextPoll }
      : agent.discoveryModelRetryAt && agent.discoveryModelRetryAt > now
        ? {
            status: WAITING_MODEL,
            reason: 'The model is rate-limited. Discovery searches resume after its retry time.',
            until: new Date(Math.max(agent.discoveryModelRetryAt.getTime(), searchDue.getTime())),
          }
        : (await readTodayXReads(tx, agentId, now)) >= xReadCap
          ? {
              status: X_READ_CAP,
              reason: `Daily X discovery read cap of ${xReadCap} reached. Searches resume tomorrow (UTC).`,
              until: new Date(
                Math.max(Date.parse(`${utcDay(now)}T00:00:00Z`) + 86_400_000, searchDue.getTime()),
              ),
            }
          : null;
    if (held && !backlog.waitingForCapacity) {
      // Keep lastPolledAt at the last real search so the interval still counts from it.
      await tx
        .update(discoveryCursors)
        .set({ lastStatus: held.status, lastError: held.reason, updatedAt: now })
        .where(
          and(eq(discoveryCursors.agentId, agentId), eq(discoveryCursors.provider, X_PROVIDER)),
        );
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          {
            ...emptyResult(held.status, cursor?.sinceId),
            evaluated: backlog.evaluated,
            pending: backlog.remaining,
            deferUntil: held.until,
          },
          nextPoll,
          jobId,
        ),
      };
    }
    if (backlog.waitingForCapacity || early) {
      return {
        kind: 'done' as const,
        result: await resolvePollContinuation(
          tx,
          agentId,
          {
            ...emptyResult(backlog.waitingForCapacity ? WAITING_CAPACITY : 'ok', cursor?.sinceId),
            evaluated: backlog.evaluated,
            pending: backlog.remaining,
            deferUntil: backlog.waitingForCapacity ? capacityRetry : searchDue,
          },
          nextPoll,
          jobId,
        ),
      };
    }
    return {
      kind: 'search' as const,
      drained: backlog.evaluated,
      agent,
      version,
      config,
      queries,
      cursor,
      sinceId: cursor?.sinceId ?? null,
    };
  });

  if (prep.kind === 'done') return prep.result;

  const maxPosts = clampDiscoveryMaxPosts(prep.config.xDiscoveryMaxPostsPerPoll);
  const querySettings = configuredXQueries(prep.config);
  const filters = normalizeDiscoveryFilters(prep.config.xDiscoveryFilters);
  // Authors and media cost extra per post. Buy them in the search only when the
  // filters or the run read them; otherwise look up authors for selected posts.
  const includeAuthors =
    !adapter.lookupUsers || filters.rules.some((rule) => rule.field.startsWith('author.'));
  const includeMedia = Boolean(configuredRoutine(prep.config, X_REPLY_ROUTINE).inspectPublicMedia);
  let window: ReturnType<typeof mergeSearchWindow>;
  let xReads = 0;
  try {
    const results = await Promise.all(
      querySettings.map(async (query) => ({
        query,
        result: await adapter.searchRecent({
          ...xQueryRequest(query, filters, now, prep.sinceId),
          untilId: prep.cursor?.untilId ?? undefined,
          maxResults: Math.min(Math.max(maxPosts, 10), 100),
          maxPosts,
          maxPages: X_DISCOVERY_PAGES_PER_QUERY,
          includeAuthors,
          includeMedia,
          signal,
        }),
      })),
    );
    xReads = results.reduce((sum, { result }) => sum + (result.reads ?? result.posts.length), 0);
    window = mergeSearchWindow(results, prep.cursor?.highWaterId ?? prep.sinceId);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'X search failed.';
    return await db().transaction(async (tx) => {
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for('update');
      const current = await readCursor(tx, agentId);
      await upsertCursor(tx, agentId, {
        sinceId: current?.sinceId ?? null,
        lastStatus: 'error',
        lastError: message.slice(0, 2000),
        lastPolledAt: now,
      });
      return resolvePollContinuation(
        tx,
        agentId,
        {
          ...emptyResult('error', current?.sinceId),
          deferUntil: nextPoll,
          error: message,
        },
        nextPoll,
        jobId,
      );
    });
  }

  const ordered = window.posts;
  const filtered = await db().transaction(async (tx) => {
    const authorIds = ordered
      .map((post) => post.authorId)
      .filter((id): id is string => Boolean(id));
    const recentlyEngagedAuthorIds = filters.skipRecentlyEngagedAuthors
      ? await loadRecentlyEngagedAuthorIds(
          tx,
          agentId,
          authorIds,
          filters.recentlyEngagedWithinHours,
          now,
        )
      : new Set<string>();
    return applyDiscoveryFilters(ordered, {
      querySettings,
      filters,
      now,
      recentlyEngagedAuthorIds,
    });
  });
  const kept = filtered.kept.filter(
    (post) =>
      scoreDiscoveryRelevance(post.text, {
        mission: prep.config.mission,
        engagementCriteria: prep.config.engagementCriteria,
        hints: matchedXQueries(post.raw, querySettings)?.map((q) => q.query),
      }).relevant,
  );
  const posts = capDiscoveryPosts(kept, maxPosts);
  const untilId = kept.length > posts.length ? posts[posts.length - 1].id : window.untilId;
  const sinceId = untilId ? prep.sinceId : window.highWater;
  if (!includeAuthors) xReads += await attachSelectedAuthors(posts, adapter, signal);
  // Fetch only selected replies, outside the database lock. Context is nested in
  // the matched event and never passed to ingestion as an independent post.
  await enrichDiscoveryReplies(
    posts.filter((post) => snapshotFromSearchPost(post).isReply),
    adapter,
    signal,
    (count) => {
      xReads += count;
    },
  );
  return db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return emptyResult('agent_missing');
    await recordXReads(tx, agentId, now, xReads);
    const [current, [version]] = await Promise.all([
      readCursor(tx, agentId),
      tx
        .select({ id: configurations.id })
        .from(configurations)
        .where(activeConfiguration(agentId))
        .orderBy(desc(configurations.version))
        .limit(1),
    ]);
    if (
      version?.id !== prep.version.id ||
      current?.sinceId !== prep.cursor?.sinceId ||
      current?.untilId !== prep.cursor?.untilId ||
      current?.highWaterId !== prep.cursor?.highWaterId
    ) {
      return resolvePollContinuation(
        tx,
        agentId,
        emptyResult('superseded', current?.sinceId),
        nextPoll,
        jobId,
      );
    }
    await persistFilteredOutPosts(
      tx,
      agentId,
      filtered.rejected.filter(({ post }) => !untilId || compareSnowflake(post.id, untilId) >= 0),
    );
    const inserted = await persistPosts(tx, agentId, posts);
    const active = canAcceptBackgroundWork(agent.lifecycle);
    const status = active ? 'ok' : `skipped_${agent.lifecycle}`;
    await upsertCursor(tx, agentId, {
      sinceId,
      untilId: untilId ?? null,
      highWaterId: untilId ? window.highWater : null,
      lastStatus: status,
      lastError: null,
      lastPolledAt: now,
    });
    if (!active) {
      const pending = (await listUnevaluatedEvents(tx, agentId)).length;
      return resolvePollContinuation(
        tx,
        agentId,
        { status, inserted: inserted.length, evaluated: 0, pending, sinceId },
        nextPoll,
        jobId,
      );
    }
    // Admit every unevaluated event (new + prior capacity rejects), not just this poll.
    const admission = evaluate
      ? await admitPendingEvents(tx, agent, prep.version.id, prep.config, options.now ?? new Date())
      : emptyAdmission;
    if (admission.waitingForCapacity) {
      await tx
        .update(discoveryCursors)
        .set({ lastStatus: WAITING_CAPACITY })
        .where(
          and(eq(discoveryCursors.agentId, agentId), eq(discoveryCursors.provider, X_PROVIDER)),
        );
    }

    const result: DiscoveryPollResult = {
      status: admission.waitingForCapacity
        ? WAITING_CAPACITY
        : admission.budgetBlocked
          ? WAITING_BUDGET
          : 'ok',
      inserted: inserted.length,
      evaluated: prep.drained + admission.evaluated,
      pending: admission.remaining,
      sinceId,
      deferUntil: admission.waitingForCapacity ? capacityRetry : nextPoll,
    };
    return resolvePollContinuation(tx, agentId, result, nextPoll, jobId);
  });
}

interface Admission {
  evaluated: number;
  waitingForCapacity: boolean;
  remaining: number;
  /** Set when a run budget refused admission; later events would be refused too. */
  budgetBlocked?: string;
}

const emptyAdmission: Admission = { evaluated: 0, waitingForCapacity: false, remaining: 0 };

/** Re-filter and admit every saved event that has no run yet. */
async function admitPendingEvents(
  tx: Tx,
  agent: typeof agents.$inferSelect,
  configurationId: string,
  config: AgentConfig,
  now: Date,
): Promise<Admission> {
  const events = await rejectPendingEventsByFilters(
    tx,
    agent.id,
    await listUnevaluatedEvents(tx, agent.id),
    normalizeDiscoveryFilters(config.xDiscoveryFilters),
    configuredXQueries(config),
    now,
  );
  return admitDiscoveryEvents(tx, agent, configurationId, events);
}

/** Admit shadow evaluation runs one at a time (shared agent lock / budget counters). */
async function admitDiscoveryEvents(
  tx: Tx,
  agent: typeof agents.$inferSelect,
  configurationId: string,
  events: (typeof sourceEvents.$inferSelect)[],
  index = 0,
  evaluated = 0,
): Promise<Admission> {
  if (index >= events.length) {
    return { evaluated, waitingForCapacity: false, remaining: 0 };
  }
  const event = events[index];
  const post: XSearchPost = {
    id: event.providerEventId,
    text: event.text,
    authorId: event.authorId ?? undefined,
    authorUsername: event.authorUsername ?? undefined,
    createdAt: event.providerCreatedAt?.toISOString(),
    raw: event.payload,
  };
  const admitted = await admitChannelEvent(tx, agent, event, {
    actor: X_DISCOVERY_ACTOR,
    configurationId,
    input: formatDiscoveryInput(post),
    recipients:
      event.authorId && xPostId.safeParse(event.authorId).success ? [`x:${event.authorId}`] : [],
  });
  if ('waitForCapacity' in admitted && admitted.waitForCapacity) {
    return {
      evaluated,
      waitingForCapacity: true,
      remaining: events.length - index,
    };
  }
  if ('budgetViolation' in admitted && admitted.budgetViolation && 'error' in admitted) {
    return {
      evaluated,
      waitingForCapacity: false,
      remaining: events.length - index,
      budgetBlocked: admitted.error,
    };
  }
  const nextCount = 'runId' in admitted && admitted.runId ? evaluated + 1 : evaluated;
  // Other hard errors (missing config, stale routine) still leave run_id null for retry.
  return admitDiscoveryEvents(tx, agent, configurationId, events, index + 1, nextCount);
}

async function readCursor(tx: Tx, agentId: string) {
  return (
    await tx
      .select()
      .from(discoveryCursors)
      .where(and(eq(discoveryCursors.agentId, agentId), eq(discoveryCursors.provider, X_PROVIDER)))
  ).at(0);
}

function emptyResult(status: string, sinceId: string | null = null): DiscoveryPollResult {
  return { status, inserted: 0, evaluated: 0, pending: 0, sinceId };
}
