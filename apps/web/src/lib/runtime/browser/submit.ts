import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';

import { browserSites, isBrowserSite } from '@/lib/browser/sites';
import {
  browserSubmitGoal,
  type BrowserSubmitInput,
  browserSubmitKey,
  type BrowserSubmitPlan,
  planBrowserSubmit,
} from '@/lib/browser/submit';
import { BudgetError } from '@/lib/budgets';
import type { Tx } from '@/lib/db';
import type { CandidateAction, PolicyContext } from '@/lib/policy/gateway';
import type { JobRecord } from '@/lib/queue/types';
import { BROWSER_PROVIDER, BROWSER_SUBMIT, performBrowserWork } from '@/lib/runtime/browser/work';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { loadOutboundForDispatch } from '@/lib/runtime/outbound/dispatch';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { actionIntents, browserAccounts, sourceEvents, xReplyCredentials } from '@/lib/schema';

const pendingOrAllowed = ['allow', 'needs-approval'];
const threadWindowMs = 7 * 24 * 60 * 60 * 1000;

/** The plan stored on an intent, re-checked when an administrator edits or approves it. */
export function storedPlan(intent: Pick<ActionIntent, 'payload'>) {
  const { site, kind, url, draft } = intent.payload;
  if (!isBrowserSite(site) || typeof kind !== 'string' || typeof url !== 'string') return null;
  const parsed = planBrowserSubmit({
    site,
    kind: kind as BrowserSubmitInput['kind'],
    target: site === 'x' && kind === 'post' ? undefined : url.replace(/submit$/, ''),
    text: typeof draft === 'string' && draft.trim() ? draft.trim() : undefined,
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

async function apiReplyExists(tx: Tx, agentId: string, postId: string) {
  const [row] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        sql`${actionIntents.idempotencyKey} like ${'%:' + postId}`,
        inArray(actionIntents.decision, pendingOrAllowed),
      ),
    )
    .limit(1);
  return Boolean(row);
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
    .select({ username: browserAccounts.username })
    .from(browserAccounts)
    .where(
      and(
        eq(browserAccounts.site, plan.site),
        ne(browserAccounts.agentId, agentId),
        inArray(sql`lower(${browserAccounts.username})`, list),
      ),
    )
    .limit(1);
  if (browser) return browser.username;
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

/** Another agent already acted in this conversation, through the browser or the X API. */
async function otherAgentInThread(tx: Tx, agentId: string, plan: BrowserSubmitPlan) {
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
        sql`${actionIntents.payload}->>'threadId' = ${plan.threadId}`,
        inArray(actionIntents.decision, pendingOrAllowed),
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
        sql`${actionIntents.idempotencyKey} like ${'%:' + plan.threadId}`,
        inArray(actionIntents.decision, pendingOrAllowed),
        gt(actionIntents.createdAt, since),
      ),
    )
    .limit(1);
  return Boolean(api);
}

async function limitReached(tx: Tx, agentId: string, plan: BrowserSubmitPlan) {
  const limit = browserSites[plan.site].limits[plan.kind];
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
  const kind = browserSites[plan.site].kinds[plan.kind].toLowerCase();
  if ((counts?.hour ?? 0) >= limit.hour)
    return `This agent reached ${limit.hour} ${browserSites[plan.site].label} ${kind} actions this hour.`;
  if ((counts?.day ?? 0) >= limit.day)
    return `This agent reached ${limit.day} ${browserSites[plan.site].label} ${kind} actions today.`;
  return null;
}

/** Checks for a declared browser action that do not depend on the gateway's grants. */
export async function bindBrowserSubmit(
  tx: Tx,
  policy: PolicyContext,
  input: BrowserSubmitInput,
): Promise<{ candidate: CandidateAction } | { error: string }> {
  const { agentId, runId } = policy;
  if (!runId) return { error: 'This tool needs a running task.' };
  const parsed = planBrowserSubmit(input);
  if ('error' in parsed) return parsed;
  const { plan } = parsed;
  const site = browserSites[plan.site];
  const [account] = await tx
    .select({
      username: browserAccounts.username,
      disclosed: browserAccounts.automationDisclosed,
      status: browserAccounts.status,
    })
    .from(browserAccounts)
    .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, plan.site)));
  if (!account) return { error: `This agent has no ${site.label} account in Orbit.` };
  if (!account.disclosed)
    return {
      error: `An administrator must confirm the ${site.label} account is labelled as automated before it can publish.`,
    };
  if (plan.handle && plan.handle === account.username.toLowerCase())
    return { error: 'Choose another account’s content, not this agent’s own.' };
  const other = await otherAgentHandle(tx, agentId, plan);
  if (other)
    return {
      error: `@${other} is operated by another Orbit agent. Orbit agents do not interact with each other.`,
    };
  if (await otherAgentInThread(tx, agentId, plan))
    return { error: 'Another Orbit agent already took part in this conversation.' };
  if (
    plan.site === 'x' &&
    plan.kind === 'reply' &&
    (await apiReplyExists(tx, agentId, plan.targetId!))
  )
    return { error: 'This agent already has a reply to this post through the X API.' };
  const limit = await limitReached(tx, agentId, plan);
  if (limit) return { error: limit };
  return {
    candidate: {
      type: BROWSER_SUBMIT,
      toolTargetRunId: runId,
      idempotencyKey: browserSubmitKey(agentId, plan, runId),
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
  let result: Awaited<ReturnType<typeof processOutboundJob>> | undefined;
  let delivered = false;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const work = performBrowserWork({
    agentId: outbound.agentId,
    site: plan.site,
    mode: 'submit',
    goal: browserSubmitGoal(plan),
    approvedText: plan.text ?? undefined,
    runId: intent.runId,
    intentId: intent.id,
    holder: `outbound:${outbound.id}`,
    maxSteps: 16,
    signal,
    requiredTool: BROWSER_SUBMIT,
    onReady: async (publish) => {
      delivered = true;
      result = await processOutboundJob(job, signal, {
        actionType: BROWSER_SUBMIT,
        prepareDelivery: (_tx, _row, current) =>
          Promise.resolve({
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
                  error: `${browserSites[plan.site].label} rejected the action (HTTP ${published.status}).`,
                  raw,
                };
              return { ok: true, id: publishedId(published.body) ?? intent.id, raw };
            },
          }),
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
