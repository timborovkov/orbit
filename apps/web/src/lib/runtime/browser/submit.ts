import { and, eq, gt, inArray, isNotNull, ne, sql } from 'drizzle-orm';

import { browserSites, isBrowserSite } from '@/lib/browser/sites';
import {
  browserSubmitGoal,
  type BrowserSubmitInput,
  browserSubmitKey,
  type BrowserSubmitPlan,
  planBrowserSubmit,
} from '@/lib/browser/submit';
import { BudgetError } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import type { JobRecord } from '@/lib/queue/types';
import { BROWSER_PROVIDER, BROWSER_SUBMIT, performBrowserWork } from '@/lib/runtime/browser/work';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { loadOutboundForDispatch } from '@/lib/runtime/outbound/dispatch';
import { limitDelay } from '@/lib/runtime/outbound/limits';
import type { OutboundProposal } from '@/lib/runtime/sessions/types';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agentBrowserSites,
  browserAccounts,
  outboundActions,
  sourceEvents,
  xReplyCredentials,
  xReplyReviewOutcomes,
  xReplyReviews,
} from '@/lib/schema';

const pendingOrAllowed = ['allow', 'needs-approval'];

/**
 * Which actions count against a new one. A proposal waits for any other that may still go out;
 * a delivery only for those that went, or two agents' waiting proposals would block each other.
 */
type Stage = 'propose' | 'deliver';
const counts = (stage: Stage) =>
  stage === 'propose'
    ? inArray(actionIntents.decision, pendingOrAllowed)
    : sql`exists (select 1 from outbound_actions sent where sent.intent_id = action_intents.id and sent.status in ('sending', 'sent'))`;
const threadWindowMs = 7 * 24 * 60 * 60 * 1000;

/** The plan stored on an intent, re-checked when an administrator edits or approves it. */
export function storedPlan(intent: Pick<ActionIntent, 'payload'>) {
  const { site, kind, url, draft, summary } = intent.payload;
  if (typeof site !== 'string' || typeof kind !== 'string' || typeof url !== 'string') return null;
  const parsed = planBrowserSubmit({
    site,
    kind: kind as BrowserSubmitInput['kind'],
    target:
      site === 'x' && kind === 'post'
        ? undefined
        : isBrowserSite(site)
          ? url.replace(/submit$/, '')
          : url,
    text: typeof draft === 'string' && draft.trim() ? draft.trim() : undefined,
    summary: typeof summary === 'string' ? summary : undefined,
  });
  return 'plan' in parsed ? parsed.plan : null;
}

/** An X reply through the API and one through the browser are the same reply. */
export async function browserReplyExists(tx: Tx, agentId: string, postId: string) {
  const [row] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, BROWSER_SUBMIT),
        eq(actionIntents.idempotencyKey, `browser.submit:x:reply:${agentId}:${postId}`),
        inArray(actionIntents.decision, pendingOrAllowed),
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function apiReplyExists(tx: Tx, agentId: string, postId: string, stage: Stage) {
  const [row] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        sql`${actionIntents.idempotencyKey} like ${'%:' + postId}`,
        counts(stage),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** A follow through the browser and one through the X API are the same follow. */
export async function browserFollowExists(tx: Tx, agentId: string, username: string) {
  const [row] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, BROWSER_SUBMIT),
        eq(
          actionIntents.idempotencyKey,
          `browser.submit:x:follow:${agentId}:${username.toLowerCase()}`,
        ),
        inArray(actionIntents.decision, pendingOrAllowed),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** A reply an administrator posted by hand for the agent, or a draft that may still be posted. */
async function manualReplyExists(tx: Tx, agentId: string, postId: string) {
  const [row] = await tx
    .select({ id: xReplyReviews.id })
    .from(xReplyReviews)
    .leftJoin(xReplyReviewOutcomes, eq(xReplyReviewOutcomes.reviewId, xReplyReviews.id))
    .where(
      and(
        eq(xReplyReviews.agentId, agentId),
        eq(xReplyReviews.postId, postId),
        sql`coalesce(${xReplyReviewOutcomes.status}, 'posted') = 'posted'`,
      ),
    )
    .limit(1);
  return Boolean(row);
}

async function apiFollowExists(tx: Tx, agentId: string, handle: string, stage: Stage) {
  // Only follows still under way: x_following drops an account the agent later unfollowed.
  const waiting =
    stage === 'propose'
      ? sql`(i.review_status = 'pending' or o.status in ('queued', 'sending'))`
      : sql`o.status = 'sending'`;
  const [row] = await tx.execute<{ found: boolean }>(sql`select (
    exists (select 1 from x_following where agent_id = ${agentId} and lower(username) = ${handle})
    or exists (
      select 1 from action_intents i left join outbound_actions o on o.intent_id = i.id
      where i.agent_id = ${agentId} and i.action_type = 'x.follow'
        and lower(i.payload->>'username') = ${handle} and ${waiting}
    )
  ) as found`);
  return Boolean(row?.found);
}

/** Handles of accounts other Orbit agents operate on this site, through the browser or the X API. */
async function otherAgentHandle(tx: Tx, agentId: string, plan: BrowserSubmitPlan) {
  const handles = new Set<string>();
  if (plan.handle && !plan.handle.startsWith('r/')) handles.add(plan.handle);
  const ids = [plan.targetId, plan.threadId].filter((id): id is string => Boolean(id));
  if (ids.length) {
    const seen = await tx
      .select({ author: sourceEvents.authorUsername })
      .from(sourceEvents)
      .where(
        and(
          eq(sourceEvents.provider, BROWSER_PROVIDER),
          inArray(
            sourceEvents.providerEventId,
            ids.map((id) => `${plan.site}:${id}`),
          ),
        ),
      )
      .limit(5);
    for (const { author } of seen) if (author) handles.add(author.replace(/^@/, '').toLowerCase());
  }
  if (!handles.size) return null;
  const list = [...handles];
  const [browser] = await tx
    .select({ handle: browserAccounts.handle })
    .from(browserAccounts)
    .where(
      and(
        eq(browserAccounts.site, plan.site),
        ne(browserAccounts.agentId, agentId),
        inArray(browserAccounts.handle, list),
      ),
    )
    .limit(1);
  if (browser) return browser.handle;
  if (plan.site !== 'x') return null;
  const [api] = await tx
    .select({ username: xReplyCredentials.username })
    .from(xReplyCredentials)
    .where(
      and(
        ne(xReplyCredentials.agentId, agentId),
        inArray(sql`lower(${xReplyCredentials.username})`, list),
      ),
    )
    .limit(1);
  return api?.username ?? null;
}

/**
 * The X conversation a post belongs to. The post id alone is only one reply in it; the
 * conversation id comes from posts Orbit has already read through the X API.
 */
async function xConversation(tx: Tx, postId: string) {
  const [row] = await tx
    .select({ threadId: sourceEvents.threadId })
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.providerEventId, postId),
        isNotNull(sourceEvents.threadId),
      ),
    )
    .limit(1);
  return row?.threadId ?? postId;
}

/** Another agent already acted in this conversation, through the browser or the X API. */
async function otherAgentInThread(tx: Tx, agentId: string, plan: BrowserSubmitPlan, stage: Stage) {
  if (!plan.threadId || plan.kind === 'follow') return false;
  const since = new Date(Date.now() - threadWindowMs);
  const [browser] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        ne(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, BROWSER_SUBMIT),
        sql`${actionIntents.payload}->>'site' = ${plan.site}`,
        sql`(${actionIntents.payload}->>'threadId' = ${plan.threadId} or ${actionIntents.payload}->>'targetId' = ${plan.threadId})`,
        counts(stage),
        gt(actionIntents.createdAt, since),
      ),
    )
    .limit(1);
  if (browser) return true;
  if (plan.site !== 'x' || plan.threadId.startsWith('dm:')) return false;
  const [api] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        ne(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        // An API reply is keyed by the post it answers: any post in this conversation counts.
        sql`(${actionIntents.idempotencyKey} like ${'%:' + plan.threadId} or exists (
          select 1 from ${sourceEvents}
          where ${sourceEvents.provider} = ${X_PROVIDER}
            and ${sourceEvents.threadId} = ${plan.threadId}
            and ${actionIntents.idempotencyKey} like '%:' || ${sourceEvents.providerEventId}
        ))`,
        counts(stage),
        gt(actionIntents.createdAt, since),
      ),
    )
    .limit(1);
  return Boolean(api);
}

type SiteLimit = { hour: number; day: number; label: string; kind: string };

/** A built-in site's limits per kind; an added site's writes per hour, and eight hours of them a day. */
async function siteLimit(
  tx: Tx,
  agentId: string,
  plan: BrowserSubmitPlan,
): Promise<SiteLimit | null> {
  if (isBrowserSite(plan.site) && plan.kind !== 'action') {
    const site = browserSites[plan.site];
    return {
      ...site.limits[plan.kind],
      label: site.label,
      kind: site.kinds[plan.kind].toLowerCase(),
    };
  }
  const [row] = await tx
    .select({ writesPerHour: agentBrowserSites.writesPerHour })
    .from(agentBrowserSites)
    .where(and(eq(agentBrowserSites.agentId, agentId), eq(agentBrowserSites.domain, plan.site)));
  if (!row) return null;
  return {
    hour: row.writesPerHour,
    day: row.writesPerHour * 8,
    label: plan.site,
    kind: 'approved',
  };
}

async function limitReached(tx: Tx, agentId: string, plan: BrowserSubmitPlan) {
  const limit = await siteLimit(tx, agentId, plan);
  if (!limit) return `${plan.site} is not one of this agent’s sites.`;
  const [counts] = await tx
    .select({
      hour: sql<number>`count(*) filter (where ${actionIntents.createdAt} > now() - interval '1 hour')::int`,
      day: sql<number>`count(*)::int`,
    })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, BROWSER_SUBMIT),
        sql`${actionIntents.payload}->>'site' = ${plan.site}`,
        sql`${actionIntents.payload}->>'kind' = ${plan.kind}`,
        inArray(actionIntents.decision, pendingOrAllowed),
        sql`${actionIntents.createdAt} > now() - interval '1 day'`,
      ),
    );
  if ((counts?.hour ?? 0) >= limit.hour)
    return `This agent reached ${limit.hour} ${limit.label} ${limit.kind} actions this hour.`;
  if ((counts?.day ?? 0) >= limit.day)
    return `This agent reached ${limit.day} ${limit.label} ${limit.kind} actions today.`;
  return null;
}

/**
 * Limits again at delivery: approvals can release many proposals at once, and the site sees
 * actions when they are sent, not when they were proposed.
 */
async function deliveryLimit(tx: Tx, agentId: string, plan: BrowserSubmitPlan, outboundId: string) {
  const limit = await siteLimit(tx, agentId, plan);
  if (!limit) return { error: `${plan.site} is no longer one of this agent’s sites.` };
  const [counts] = await tx
    .select({
      hour: sql<number>`count(*) filter (where ${outboundActions.dispatchedAt} > now() - interval '1 hour')::int`,
      day: sql<number>`count(*)::int`,
    })
    .from(outboundActions)
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(
      and(
        eq(outboundActions.agentId, agentId),
        eq(outboundActions.actionType, BROWSER_SUBMIT),
        ne(outboundActions.id, outboundId),
        inArray(outboundActions.status, ['sending', 'sent']),
        sql`${outboundActions.dispatchedAt} > now() - interval '1 day'`,
        sql`${actionIntents.payload}->>'site' = ${plan.site}`,
        sql`${actionIntents.payload}->>'kind' = ${plan.kind}`,
      ),
    );
  const { kind, label } = limit;
  if ((counts?.day ?? 0) >= limit.day)
    return {
      error: `Waiting: this agent sent ${limit.day} ${label} ${kind} actions in the last day.`,
      deferUntil: new Date(Date.now() + 60 * 60_000),
    };
  if ((counts?.hour ?? 0) >= limit.hour)
    return {
      error: `Waiting: this agent sent ${limit.hour} ${label} ${kind} actions in the last hour.`,
      deferUntil: new Date(Date.now() + 15 * 60_000),
    };
  return null;
}

/** Why a built-in site's action may not go out: the account, and other Orbit agents. */
async function builtInRefusal(
  tx: Tx,
  agentId: string,
  plan: BrowserSubmitPlan,
  stage: Stage,
): Promise<string | null> {
  if (!isBrowserSite(plan.site)) return null;
  const site = browserSites[plan.site];
  const [account] = await tx
    .select({
      handle: browserAccounts.handle,
      disclosed: browserAccounts.automationDisclosed,
      status: browserAccounts.status,
    })
    .from(browserAccounts)
    .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, plan.site)));
  if (!account) return `This agent has no ${site.label} account in Orbit.`;
  if (!account.disclosed)
    return `An administrator must confirm the ${site.label} account is labelled as automated before it can publish.`;
  if (plan.handle && plan.handle === account.handle)
    return 'Choose another account’s content, not this agent’s own.';
  const other = await otherAgentHandle(tx, agentId, plan);
  if (other)
    return `@${other} is operated by another Orbit agent. Orbit agents do not interact with each other.`;
  if (await otherAgentInThread(tx, agentId, plan, stage))
    return 'Another Orbit agent already took part in this conversation.';
  if (
    plan.site === 'x' &&
    plan.kind === 'reply' &&
    (await apiReplyExists(tx, agentId, plan.targetId!, stage))
  )
    return 'This agent already has a reply to this post through the X API.';
  if (
    plan.site === 'x' &&
    plan.kind === 'reply' &&
    (await manualReplyExists(tx, agentId, plan.targetId!))
  )
    return 'This agent already has a reply to this post in manual review.';
  if (
    plan.site === 'x' &&
    plan.kind === 'follow' &&
    (await apiFollowExists(tx, agentId, plan.handle!, stage))
  )
    return 'This agent already follows this account through the X API.';
  return null;
}

/** Why an added site's action may not go out: an unlabelled account, or another agent's page. */
async function addedSiteRefusal(
  tx: Tx,
  agentId: string,
  plan: BrowserSubmitPlan,
): Promise<string | null> {
  const [account] = await tx
    .select({ disclosed: browserAccounts.automationDisclosed })
    .from(browserAccounts)
    .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, plan.site)));
  if (account && !account.disclosed)
    return `An administrator must confirm the ${plan.site} account is labelled as automated before it can act.`;
  const others = await tx
    .select({ handle: browserAccounts.handle })
    .from(browserAccounts)
    .where(and(eq(browserAccounts.site, plan.site), ne(browserAccounts.agentId, agentId)));
  const segments = new Set(
    (URL.parse(plan.url)?.pathname ?? '')
      .toLowerCase()
      .split('/')
      .map((segment) => segment.replace(/^@/, '')),
  );
  const other = others.find(({ handle }) => segments.has(handle.toLowerCase()));
  if (other)
    return `${other.handle} is operated by another Orbit agent. Orbit agents do not interact with each other.`;
  return null;
}

/**
 * The checks made when the action was proposed, again at delivery: an approval can come days
 * later, after an account changed or another agent joined the conversation.
 */
async function deliveryRefusal(tx: Tx, agentId: string, stored: BrowserSubmitPlan) {
  if (!isBrowserSite(stored.site)) return addedSiteRefusal(tx, agentId, stored);
  const plan =
    stored.site === 'x' && stored.targetId && stored.threadId
      ? { ...stored, threadId: await xConversation(tx, stored.targetId) }
      : stored;
  return builtInRefusal(tx, agentId, plan, 'deliver');
}

/**
 * Checks for a declared browser action that do not depend on the gateway's grants. `callKey` tells
 * two actions without a target of their own, such as posts, apart.
 */
export async function bindBrowserSubmit(
  tx: Tx,
  agentId: string,
  input: BrowserSubmitInput,
  callKey: string,
): Promise<Pick<OutboundProposal, 'candidate'> | { error: string }> {
  const parsed = planBrowserSubmit(input);
  if ('error' in parsed) return parsed;
  const plan =
    parsed.plan.site === 'x' && parsed.plan.targetId && parsed.plan.threadId
      ? { ...parsed.plan, threadId: await xConversation(tx, parsed.plan.targetId) }
      : parsed.plan;
  if (!isBrowserSite(plan.site)) return bindAddedSiteAction(tx, agentId, plan, callKey);
  const refused = await builtInRefusal(tx, agentId, plan, 'propose');
  if (refused) return { error: refused };
  const limit = await limitReached(tx, agentId, plan);
  if (limit) return { error: limit };
  return {
    candidate: {
      type: BROWSER_SUBMIT,
      idempotencyKey: browserSubmitKey(agentId, plan, callKey),
      recipients: plan.handle ? [`${plan.site}:${plan.handle}`] : [],
      payload: {
        site: plan.site,
        kind: plan.kind,
        url: plan.url,
        targetId: plan.targetId,
        threadId: plan.threadId,
        handle: plan.handle,
        draft: plan.text,
      },
    },
  };
}

/**
 * An added site's declared write. Only an Ask-first site takes one, and it always waits for an
 * administrator: Orbit cannot check what the site's own requests target.
 */
async function bindAddedSiteAction(
  tx: Tx,
  agentId: string,
  plan: BrowserSubmitPlan,
  callKey: string,
): Promise<Pick<OutboundProposal, 'candidate'> | { error: string }> {
  const [site] = await tx
    .select({ writeMode: agentBrowserSites.writeMode })
    .from(agentBrowserSites)
    .where(and(eq(agentBrowserSites.agentId, agentId), eq(agentBrowserSites.domain, plan.site)));
  if (!site) return { error: `${plan.site} is not one of this agent’s sites.` };
  if (site.writeMode === 'read') return { error: `${plan.site} is read-only for this agent.` };
  if (site.writeMode === 'full')
    return { error: `${plan.site} allows changes directly: use browser_task there.` };
  const refused = await addedSiteRefusal(tx, agentId, plan);
  if (refused) return { error: refused };
  const limit = await limitReached(tx, agentId, plan);
  if (limit) return { error: limit };
  return {
    candidate: {
      type: BROWSER_SUBMIT,
      idempotencyKey: browserSubmitKey(agentId, plan, callKey),
      requiresReview: true,
      recipients: [],
      payload: {
        site: plan.site,
        kind: plan.kind,
        url: plan.url,
        targetId: plan.targetId,
        threadId: null,
        handle: null,
        summary: plan.summary,
        // Shown on the approval: what the agent says it will do, and the page it will do it on.
        reason: `${plan.summary} · ${plan.url}`,
        draft: plan.text,
      },
    },
  };
}

/** The id the site gave the published object, when its response names one. */
export function publishedId(body: unknown): string | null {
  // X returns the new post's rest_id; Reddit returns the thing's fullname as `name`. Look for
  // rest_id first so an X author's display name is never taken for an id.
  const wanted = [
    ['rest_id', /^\d{1,25}$/],
    ['name', /^t\d_[a-z0-9]{1,12}$/],
  ] as const;
  for (const [field, shape] of wanted) {
    const queue: unknown[] = [body];
    for (let seen = 0; queue.length && seen < 200; seen++) {
      const value = queue.shift();
      if (!value || typeof value !== 'object') continue;
      for (const [key, entry] of Object.entries(value)) {
        if (key === field && typeof entry === 'string' && shape.test(entry)) return entry;
        if (entry && typeof entry === 'object') queue.push(entry);
      }
    }
  }
  return null;
}

async function mayNotDeliver(
  tx: Tx,
  plan: BrowserSubmitPlan,
  outbound: { id: string; agentId: string },
): Promise<{ error: string; deferUntil?: Date } | null> {
  const refused = await deliveryRefusal(tx, outbound.agentId, plan);
  if (refused) return { error: refused };
  const held = await limitDelay(
    tx,
    outbound.agentId,
    { type: BROWSER_SUBMIT, payload: { kind: plan.kind } },
    outbound.id,
  );
  return held
    ? { error: held.reason, deferUntil: held.until }
    : deliveryLimit(tx, outbound.agentId, plan, outbound.id);
}

/**
 * Deliver an approved browser action. The browser model prepares it outside any transaction;
 * the dispatch transaction then re-checks policy and pause and clicks the prepared control once.
 */
export async function dispatchBrowserSubmit(job: JobRecord, signal: AbortSignal) {
  const { processOutboundJob } = await import('@/lib/runtime/outbound/process');
  const fail =
    (error: string, deferUntil?: Date): ChannelAction['prepareDelivery'] =>
    () =>
      Promise.resolve({ error, deferUntil });
  const outboundId = job.payload.outboundId;
  const loaded = typeof outboundId === 'string' ? await loadOutboundForDispatch(outboundId) : null;
  const plan = loaded && storedPlan(loaded.intent);
  if (
    !loaded ||
    !plan ||
    loaded.outbound.status !== 'queued' ||
    loaded.intent.decision !== 'allow' ||
    (loaded.intent.reviewStatus !== null && loaded.intent.reviewStatus !== 'approved')
  )
    return processOutboundJob(job, signal, {
      actionType: BROWSER_SUBMIT,
      prepareDelivery: fail('The browser action is no longer ready to deliver.'),
    });
  const { outbound, intent } = loaded;
  // Checked before preparing so a full hour does not spend a browser session.
  const waiting = await db().transaction((tx) => mayNotDeliver(tx, plan, outbound));
  if (waiting)
    return processOutboundJob(job, signal, {
      actionType: BROWSER_SUBMIT,
      prepareDelivery: fail(waiting.error, waiting.deferUntil),
    });
  let result: Awaited<ReturnType<typeof processOutboundJob>> | undefined;
  let delivered = false;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const work = performBrowserWork({
    agentId: outbound.agentId,
    site: plan.site,
    mode: 'submit',
    goal: browserSubmitGoal(plan),
    approvedText: plan.text ?? undefined,
    submission: plan,
    agentSession: intent.sessionId ? { id: intent.sessionId } : undefined,
    intentId: intent.id,
    holder: `outbound:${outbound.id}`,
    maxSteps: 16,
    signal,
    requiredTool: BROWSER_SUBMIT,
    onReady: async (publish) => {
      delivered = true;
      result = await processOutboundJob(job, signal, {
        actionType: BROWSER_SUBMIT,
        prepareDelivery: async (tx, _row, current) => {
          // Checked again under the dispatch lock, so parallel deliveries cannot both pass.
          const refused = await mayNotDeliver(tx, plan, outbound);
          if (refused) return refused;
          return {
            recipients: current.recipients,
            provider: BROWSER_PROVIDER,
            async send() {
              const published = await publish();
              if (!published.sent) return { ok: false, retryable: false, error: published.error };
              const raw = {
                site: plan.site,
                kind: plan.kind,
                url: plan.url,
                status: published.status,
              };
              if (!published.ok)
                return {
                  ok: false,
                  retryable: false,
                  error:
                    published.error ??
                    `${isBrowserSite(plan.site) ? browserSites[plan.site].label : plan.site} rejected the action (HTTP ${published.status}).`,
                  raw,
                };
              return { ok: true, id: publishedId(published.body) ?? intent.id, raw };
            },
          };
        },
      });
    },
  });
  const outcome = await work.catch((error: unknown) => {
    if (error instanceof BudgetError) return { status: 'budget' as const, summary: error.message };
    throw error;
  });
  if (delivered) return result;
  const retry =
    outcome.status === 'busy'
      ? later(2)
      : outcome.status === 'challenge' || outcome.status === 'budget'
        ? later(60)
        : undefined;
  return processOutboundJob(job, signal, {
    actionType: BROWSER_SUBMIT,
    prepareDelivery: fail(outcome.summary, retry),
  });
}
