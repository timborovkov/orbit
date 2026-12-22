import { and, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { notifyApprovalPending } from '@/lib/approvals/notify';
import { actionNeedsApproval, mergeApprovalTools } from '@/lib/approvals/rules';
import {
  BudgetError,
  type BudgetSnapshot,
  type BudgetViolation,
  budgetViolationMessage,
  checkOutboundBudgets,
  checkRequestBudgets,
  hasSpendCap,
  parseBudgets,
} from '@/lib/budgets';
import { type Db, db, type Tx } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { mcpToolId, mcpToolIsReadOnly, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import { recipientConsentFailure } from '@/lib/policy/consent';
import type { ExecutionContext } from '@/lib/policy/execution-context';
import { authorizeOutboundDispatch } from '@/lib/policy/outbound';
import type { ConsentScope } from '@/lib/policy/scopes';
import { isWebTool, WEB_CRAWL } from '@/lib/research';
import { channelAction } from '@/lib/runtime/channels/registry';
import { retryableStore } from '@/lib/runtime/errors';
import { PEOPLE_INTRODUCE, peopleGrant } from '@/lib/runtime/introductions/types';
import { HISTORY_SEARCH, MEMORY_CAPTURE, MEMORY_SEARCH } from '@/lib/runtime/memory/types';
import { postLimitRefusal } from '@/lib/runtime/outbound/limits';
import { crawlAllowed, publicPageUrl } from '@/lib/runtime/research/urls';
import { inEvaluation } from '@/lib/runtime/sessions/types';
import { xActionGrant } from '@/lib/runtime/x/grants';
import { manualXReplyMessage } from '@/lib/runtime/x/manual-reply-input';
import { X_ENGAGE_GRANT } from '@/lib/runtime/x/reply-input';
import { X_READ, X_READ_USES } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agentIntroductionRecipients,
  agentMcpConnections,
  agents,
  agentSessions,
  agentSkills,
  controls,
  mcpConnections,
  type McpTransport,
  outboundActions,
  policyDecisions,
  type SessionKind,
  skills,
  usageCounters,
} from '@/lib/schema';
import { isTregCapability, isTregOperation } from '@/lib/treg';

const parentSessions = alias(agentSessions, 'parent_session');

export type PolicyDecision = 'allow' | 'deny' | 'needs-approval' | 'suppressed';

export interface CandidateAction {
  /** The tool may ask for a review of this one action. */
  requiresReview?: boolean;
  type: string;
  /** The permission that covers this action when it is not `type`. Orbit decides it from its records. */
  grant?: string;
  payload?: Record<string, unknown>;
  idempotencyKey: string;
  /** The session tool call making the proposal. */
  callKey?: string;
  notBefore?: Date;
  /** When true, this is a read-only tool invocation rather than an external write. */
  readOnly?: boolean;
  webCrawlUrl?: string;
  tregCredentialReady?: boolean;
  savedTregResult?: boolean;
  tregBudgetBlocked?: boolean;
  recipients?: string[];
  executionToken?: string;
  introductionAssignmentId?: string;
  mcp?: { connectionId: string; name: string; url: string; transport: McpTransport };
}

export interface PolicyContext {
  actor: string;
  agentId: string;
  /** The session doing the work. Actions that no session proposed have none. */
  session?: Pick<typeof agentSessions.$inferSelect, 'id' | 'kind' | 'simulated' | 'memorySnapshot'>;
  /** An evaluation is a replay, which always suppresses external writes. */
  executionContext: ExecutionContext;
  lifecycle: LifecycleState;
  manualXReplyReview?: boolean;
  enabledTools: string[];
  introductionAssignmentId?: string;
  webCrawlScopes?: string[];
  approvalTools: string[];
  approvalSpendCents: number | null;
  approvalExpiresAfterHours: number | null;
  consentRequiredTools: ConsentScope[];
  budgets: ReturnType<typeof parseBudgets>;
  globalPaused: boolean;
  usage: BudgetSnapshot['day'] & { month: BudgetSnapshot['month'] };
}

export interface PolicyResult {
  decision: PolicyDecision;
  reasons: string[];
  intentId: string;
  created?: boolean;
  payload?: Record<string, unknown>;
  violation?: BudgetViolation;
}

type Store = Db | Tx;

function emptyUsage() {
  return {
    spendMicros: BigInt(0),
    requests: 0,
    outboundActions: 0,
  };
}

export async function loadPolicyContext(
  agentId: string,
  actor: string,
  options: { sessionId?: string | null; store?: Store } = {},
): Promise<PolicyContext | null> {
  const store = options.store ?? db();
  const [row] = await store
    .select({ agent: agents, assignmentId: agentIntroductionRecipients.id })
    .from(agents)
    .leftJoin(agentIntroductionRecipients, eq(agentIntroductionRecipients.agentId, agents.id))
    .where(eq(agents.id, agentId));
  if (!row) return null;
  const { agent } = row;
  const session = options.sessionId
    ? (
        await store
          .select({
            id: agentSessions.id,
            // A delegated task is bound by whatever its parent is for.
            kind: sql<SessionKind>`coalesce(${parentSessions.kind}, ${agentSessions.kind})`,
            simulated: agentSessions.simulated,
            memorySnapshot: agentSessions.memorySnapshot,
          })
          .from(agentSessions)
          .leftJoin(parentSessions, eq(parentSessions.id, agentSessions.parentId))
          .where(and(eq(agentSessions.id, options.sessionId), eq(agentSessions.agentId, agentId)))
      ).at(0)
    : undefined;
  if (options.sessionId && !session) return null;
  const global = (await store.select().from(controls).where(eq(controls.id, 1))).at(0);
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const counters = await store
    .select()
    .from(usageCounters)
    .where(eq(usageCounters.agentId, agentId));
  const day = counters.find((row) => row.period === 'day' && row.periodStart === today);
  const month = counters.find((row) => row.period === 'month' && row.periodStart === monthStart);
  return {
    actor,
    agentId,
    session,
    executionContext: session && inEvaluation(session) ? 'replay' : 'standard',
    lifecycle: agent.lifecycle,
    manualXReplyReview: agent.manualXReplyReview,
    enabledTools: Array.isArray(agent.enabledTools) ? agent.enabledTools : [],
    introductionAssignmentId: row.assignmentId ?? undefined,
    webCrawlScopes: agent.webCrawlScopes,
    approvalTools: mergeApprovalTools(agent.approvalTools, global?.approvalTools),
    approvalSpendCents: agent.approvalSpendCents,
    approvalExpiresAfterHours: agent.approvalExpiresAfterHours,
    consentRequiredTools: agent.consentRequiredTools,
    budgets: parseBudgets(agent.budgets),
    globalPaused: global?.paused ?? true,
    usage: {
      ...(day
        ? {
            spendMicros: day.spendMicros,
            requests: day.requests,
            outboundActions: day.outboundActions,
          }
        : emptyUsage()),
      month: month
        ? {
            spendMicros: month.spendMicros,
            requests: month.requests,
            outboundActions: month.outboundActions,
          }
        : emptyUsage(),
    },
  };
}

/** Whether a session is asking, rather than an administrator or a detached check. */
function isOwned(ctx: PolicyContext, action: CandidateAction) {
  return Boolean(action.executionToken && ctx.session);
}

function isMeteredLookup(type: string) {
  return (
    type === 'social.feed' ||
    type === 'browser.task' ||
    type.startsWith('x.following.') ||
    type === X_READ ||
    isWebTool(type) ||
    (isTregCapability(type) && !type.startsWith('treg.write.'))
  );
}

/** An agent whose list names no native tool may use them all. */
function nativeToolGranted(enabledTools: readonly string[], type: string) {
  // knowledge.search is opt-in and must not flip empty-list semantics for other native tools.
  const native = enabledTools.filter((tool) => {
    return (
      !isMeteredLookup(tool) &&
      tool !== KNOWLEDGE_SEARCH_TOOL &&
      tool !== X_ENGAGE_GRANT &&
      !peopleGrant.safeParse(tool).success &&
      !channelAction(tool)
    );
  });
  return !native.length || native.includes(type);
}

export function evaluateCandidate(
  ctx: PolicyContext,
  action: CandidateAction,
  consentFailure: string | null = null,
  mcpGranted = false,
  options: { skipApproval?: boolean } = {},
): {
  decision: PolicyDecision;
  reasons: string[];
  violation?: BudgetViolation;
} {
  const reasons: string[] = [];
  const grant = action.grant ?? action.type;
  if (ctx.lifecycle === 'stopped') {
    reasons.push('Agent is stopped; external writes are blocked.');
    return { decision: 'deny', reasons };
  }

  if (ctx.lifecycle === 'paused') {
    reasons.push('Agent is paused. Resume it before approving outbound actions.');
    return { decision: 'deny', reasons };
  }

  if (ctx.session?.simulated && !action.readOnly)
    return {
      decision: 'suppressed',
      reasons: ['This session is a test. External writes are recorded without dispatch.'],
    };
  if (action.savedTregResult && action.readOnly && isTregCapability(action.type)) {
    const allowed = isOwned(ctx, action) && ctx.enabledTools.includes(action.type);
    return {
      decision: allowed ? 'allow' : 'deny',
      reasons: [allowed ? 'Read saved Treg result.' : 'This Treg grant is unavailable.'],
    };
  }
  let readGranted = false;
  if (action.type === X_READ) {
    if (!X_READ_USES.some((type) => ctx.enabledTools.includes(type)) && !ctx.manualXReplyReview)
      return { decision: 'deny', reasons: ['Nothing this agent may do needs X.'] };
    readGranted = true;
  }
  if (ctx.manualXReplyReview && action.type === 'x.reply' && !action.readOnly) {
    return { decision: 'suppressed', reasons: [manualXReplyMessage] };
  }
  if (peopleGrant.safeParse(action.type).success) {
    if (!isOwned(ctx, action)) {
      return { decision: 'deny', reasons: ['People tools require an owned session.'] };
    }
    if (
      action.type === PEOPLE_INTRODUCE &&
      action.introductionAssignmentId !== ctx.introductionAssignmentId
    ) {
      return {
        decision: 'deny',
        reasons: ['The agent’s introduction recipient assignment changed.'],
      };
    }
    if (
      !(action.type === PEOPLE_INTRODUCE && ctx.introductionAssignmentId) &&
      !ctx.enabledTools.includes(action.type)
    ) {
      return { decision: 'deny', reasons: [`Tool ${action.type} is not enabled for this agent.`] };
    }
    if (ctx.executionContext === 'replay') {
      return { decision: 'deny', reasons: ['Replay uses the saved case and its memory snapshot.'] };
    }
    return { decision: 'allow', reasons: ['People tool permitted for this agent.'] };
  }

  // Internal memory operations are tied to a persisted, owned session. Capture does
  // not dispatch outbound actions or change any configuration or permissions.
  if (
    action.type === MEMORY_CAPTURE ||
    action.type === MEMORY_SEARCH ||
    action.type === HISTORY_SEARCH
  ) {
    if (!isOwned(ctx, action)) {
      return { decision: 'deny', reasons: ['Memory requires an owned session.'] };
    }
    if (action.type === MEMORY_CAPTURE && ctx.executionContext === 'replay') {
      return { decision: 'deny', reasons: ['An evaluation can read memory only.'] };
    }
    return { decision: 'allow', reasons: ['Agent memory operation permitted.'] };
  }

  if (!action.readOnly && !canAcceptBackgroundWork(ctx.lifecycle)) {
    reasons.push(`Agent lifecycle ${ctx.lifecycle} does not accept this work.`);
    return { decision: 'deny', reasons };
  }

  const meteredLookup = isMeteredLookup(action.type);
  if (
    meteredLookup &&
    (!action.readOnly || !isOwned(ctx, action) || ctx.executionContext === 'replay')
  ) {
    return {
      decision: 'deny',
      reasons: [
        isTregOperation(action.type)
          ? 'Treg requires an active authorised session.'
          : 'External lookups require an active authorised session.',
      ],
    };
  }
  if (action.type === WEB_CRAWL && ctx.enabledTools.includes(WEB_CRAWL)) {
    const seed = publicPageUrl(action.webCrawlUrl ?? '');
    if (!seed || !crawlAllowed(seed, ctx.webCrawlScopes ?? [])) {
      return {
        decision: 'deny',
        reasons: ['The crawl URL is outside this agent’s approved scope.'],
      };
    }
  }
  const isMcp = action.type.startsWith('mcp:');
  if (action.type === 'social.feed' && ctx.session?.simulated)
    return { decision: 'deny', reasons: ['A test cannot read the connected account’s feed.'] };
  const unmetered = action.type === 'load_skill' || isMcp;
  const registered = channelAction(action.type);
  if (registered && !ctx.enabledTools.includes(grant)) {
    return { decision: 'deny', reasons: [`Tool ${grant} is not enabled for this agent.`] };
  }
  const toolDenied = isMcp
    ? !mcpGranted
    : action.type === 'load_skill'
      ? false
      : meteredLookup || action.type === KNOWLEDGE_SEARCH_TOOL
        ? !readGranted && !ctx.enabledTools.includes(action.type)
        : !registered && !nativeToolGranted(ctx.enabledTools, action.type);
  if (toolDenied) {
    reasons.push(`Tool ${action.type} is not enabled for this agent.`);
    return { decision: 'deny', reasons };
  }

  if (
    isTregCapability(action.type) &&
    (action.readOnly || action.tregCredentialReady !== undefined)
  ) {
    if (action.tregBudgetBlocked)
      return { decision: 'deny', reasons: ['Treg spending limit reached.'] };
    if (!action.tregCredentialReady)
      return {
        decision: 'deny',
        reasons: ['Configure a usable Treg key in Access or the deployment environment.'],
      };
  }

  const snapshot: BudgetSnapshot = {
    budgets: ctx.budgets,
    day: {
      spendMicros: ctx.usage.spendMicros,
      requests: ctx.usage.requests,
      outboundActions: ctx.usage.outboundActions,
    },
    month: ctx.usage.month,
  };

  if (!action.readOnly) {
    const outbound = checkOutboundBudgets(snapshot);
    if (outbound) {
      reasons.push(budgetViolationMessage(outbound));
      return { decision: 'deny', reasons, violation: outbound };
    }

    if (consentFailure) return { decision: 'deny', reasons: [consentFailure] };

    // Replay suppresses before approval so comparisons never suspend for review.
    if (ctx.executionContext === 'replay') {
      reasons.push('Replay execution suppresses all external writes.');
      return { decision: 'suppressed', reasons };
    }

    // Record approval proposals even while the global pause is on; pause still
    // blocks approve-time rechecks and dispatch (skipApproval path below).
    if (
      !options.skipApproval &&
      actionNeedsApproval({
        actionType: grant,
        requiredByAdapter:
          action.requiresReview ||
          registered?.action.alwaysRequiresApproval ||
          (ctx.lifecycle === 'shadow' && registered?.action.reviewInShadow),
        approvalTools: ctx.approvalTools,
        approvalSpendCents: ctx.approvalSpendCents,
        daySpendMicros: ctx.usage.spendMicros,
      })
    ) {
      return {
        decision: 'needs-approval',
        reasons: ['An administrator must review this proposal.'],
      };
    }

    if (ctx.globalPaused) {
      reasons.push('Global outbound pause is enabled. Release it before approving.');
      return { decision: 'deny', reasons };
    }

    // Structural outbound gate — replay refuses; live needs a write adapter.
    const dispatch = authorizeOutboundDispatch({
      executionContext: ctx.executionContext,
      lifecycle: ctx.lifecycle,
      adapterAvailable: Boolean(registered),
    });
    if (!dispatch.allowed) {
      reasons.push(
        ctx.lifecycle === 'live'
          ? 'Live mode is active, but no external action adapter is configured for this action. Proposal suppressed.'
          : 'Practice mode sends nothing. The proposal was recorded only.',
      );
      return { decision: 'suppressed', reasons };
    }
    reasons.push('Authorized for outbound dispatch.');
    return { decision: 'allow', reasons };
  }

  // load_skill and authorized MCP tools add neither inference requests nor spend —
  // the reservation for the model call already covers them (and may exactly fill the spend cap).
  const requestLimit = unmetered
    ? checkRequestBudgets(snapshot, BigInt(0), 0, { checkSpend: false })
    : checkRequestBudgets(snapshot, BigInt(0), 1, { checkSpend: !meteredLookup });
  if (requestLimit) {
    reasons.push(budgetViolationMessage(requestLimit));
    return { decision: 'deny', reasons, violation: requestLimit };
  }

  reasons.push('Read-only tool permitted within budgets.');
  return { decision: 'allow', reasons };
}

/** Whether `token` still holds the session. Another worker taking over rotates it. */
async function ownsSession(tx: Tx, agentId: string, id: string, token?: string) {
  if (!token) return false;
  const [owned] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.id, id),
        eq(agentSessions.agentId, agentId),
        eq(agentSessions.executionToken, token),
        eq(agentSessions.status, 'awake'),
      ),
    )
    .for('update');
  return Boolean(owned);
}

/**
 * Single choke point for candidate actions. Always stores an action intent and
 * idempotency key before any dispatch would occur, then records the decision
 * in the same transaction so retries cannot leave intent without audit.
 */
export async function authorizeAction(
  ctx: PolicyContext,
  action: CandidateAction,
  store?: Tx,
): Promise<PolicyResult> {
  const authorize = async (tx: Tx): Promise<PolicyResult> => {
    // Serialize against lifecycle changes, consent changes, and competing reviews.
    const agent = (
      await tx
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, ctx.agentId))
        .for('update')
    ).at(0);
    const current =
      agent &&
      (await loadPolicyContext(ctx.agentId, ctx.actor, { sessionId: ctx.session?.id, store: tx }));
    const { session } = ctx;
    if (
      !current ||
      !session ||
      !(await ownsSession(tx, ctx.agentId, session.id, action.executionToken))
    )
      throw new BudgetError('cancelled');
    action = { ...action, grant: await xActionGrant(tx, ctx.agentId, action) };
    const recipients = action.recipients ?? [];
    const consentFailure =
      action.readOnly || action.type === MEMORY_CAPTURE
        ? null
        : await recipientConsentFailure(
            tx,
            current.agentId,
            action.type,
            recipients,
            current.consentRequiredTools,
            action.payload,
          );
    const limitFailure = action.readOnly
      ? null
      : await postLimitRefusal(tx, current.agentId, action);
    const mcp = action.type.startsWith('mcp:') && action.readOnly ? action.mcp : undefined;
    const grant =
      mcp &&
      (
        await tx
          .select({
            name: mcpConnections.name,
            allowlist: mcpConnections.toolAllowlist,
            toolNames: agentMcpConnections.toolNames,
          })
          .from(agentMcpConnections)
          .innerJoin(mcpConnections, eq(mcpConnections.id, agentMcpConnections.connectionId))
          .where(
            and(
              eq(agentMcpConnections.agentId, ctx.agentId),
              eq(mcpConnections.id, mcp.connectionId),
              eq(mcpConnections.url, mcp.url),
              eq(mcpConnections.transport, mcp.transport),
            ),
          )
          .for('share', { of: mcpConnections })
      ).at(0);
    const mcpGranted = Boolean(
      mcp &&
      grant &&
      action.type === mcpToolId(grant.name, mcp.name) &&
      grant.toolNames.includes(mcp.name) &&
      mcpToolIsReadOnly(normalizeMcpAllowlist(grant.allowlist), mcp.name),
    );
    const skillAttached =
      action.type !== 'load_skill' ||
      (
        await tx
          .select({ id: skills.id })
          .from(agentSkills)
          .innerJoin(skills, eq(skills.id, agentSkills.skillId))
          .where(
            and(
              eq(agentSkills.agentId, ctx.agentId),
              eq(skills.name, typeof action.payload?.name === 'string' ? action.payload.name : ''),
            ),
          )
          .limit(1)
      ).length > 0;
    const evaluated = skillAttached
      ? evaluateCandidate(current, action, consentFailure ?? limitFailure, mcpGranted)
      : {
          decision: 'deny' as const,
          reasons: ['Skill is no longer attached to this agent.'],
          violation: undefined,
        };
    const existing = (
      await tx
        .select()
        .from(actionIntents)
        .where(
          and(
            eq(actionIntents.agentId, ctx.agentId),
            eq(actionIntents.idempotencyKey, action.idempotencyKey),
          ),
        )
        .limit(1)
        .for('update')
    ).at(0);
    // A refusal by policy, such as during a pause, holds only while its cause does. A person's
    // decision and anything queued, sent or possibly sent stay final. A delivery that was blocked
    // before it reached the provider has given up its key, so its target is found free here.
    const retry =
      existing?.decision === 'deny' &&
      evaluated.decision !== 'deny' &&
      !existing.reviewStatus &&
      !(
        await tx
          .select({ id: outboundActions.id })
          .from(outboundActions)
          .where(eq(outboundActions.intentId, existing.id))
          .limit(1)
      ).length;
    if (existing && !retry) {
      if (evaluated.decision === 'deny' && existing.decision !== 'deny') {
        // Record the fresh policy outcome without rewriting the original human decision.
        await tx.insert(policyDecisions).values({
          agentId: current.agentId,
          sessionId: session.id,
          actionType: action.type,
          decision: evaluated.decision,
          reasons: evaluated.reasons,
          intentId: existing.id,
          actor: current.actor,
        });
        return {
          ...evaluated,
          intentId: existing.id,
          payload: existing.payload,
        };
      }
      const audit = (
        await tx
          .select({ id: policyDecisions.id })
          .from(policyDecisions)
          .where(eq(policyDecisions.intentId, existing.id))
          .limit(1)
      ).at(0);
      if (!audit) {
        await tx.insert(policyDecisions).values({
          agentId: ctx.agentId,
          sessionId: session.id,
          actionType: action.type,
          decision: existing.decision,
          reasons: Array.isArray(existing.reasons) ? existing.reasons : [],
          intentId: existing.id,
          actor: ctx.actor,
        });
      }
      return {
        decision: existing.decision as PolicyDecision,
        reasons: Array.isArray(existing.reasons) ? existing.reasons : [],
        intentId: existing.id,
        payload: existing.payload,
      };
    }

    // Research provider requests use the existing request counters. Crawl page usage is reserved
    // separately by the crawl admission transaction and OpenRouter spend is independent.
    if (!action.savedTregResult && isMeteredLookup(action.type) && evaluated.decision === 'allow') {
      await recordRequestUsage(
        tx,
        ctx.agentId,
        new Date().toISOString().slice(0, 10),
        BigInt(0),
        1,
      );
    }

    const reviewExpiresAt =
      evaluated.decision === 'needs-approval' && current.approvalExpiresAfterHours
        ? new Date(Date.now() + current.approvalExpiresAfterHours * 60 * 60 * 1000)
        : null;
    const values = {
      agentId: ctx.agentId,
      sessionId: session.id,
      callKey: action.callKey,
      notBefore: action.notBefore,
      actionType: action.type,
      payload: action.payload ?? {},
      recipients,
      reviewStatus: evaluated.decision === 'needs-approval' ? ('pending' as const) : null,
      reviewExpiresAt,
      idempotencyKey: action.idempotencyKey,
      decision: evaluated.decision,
      reasons: evaluated.reasons,
    } satisfies typeof actionIntents.$inferInsert;
    const intent = (
      existing
        ? await tx
            .update(actionIntents)
            // Limits count from when an action was let through, not from when it was refused.
            .set({ ...values, createdAt: new Date() })
            .where(eq(actionIntents.id, existing.id))
            .returning()
        : await tx.insert(actionIntents).values(values).returning()
    ).at(0);
    if (!intent) throw new Error('Failed to persist action intent');

    await tx.insert(policyDecisions).values({
      agentId: ctx.agentId,
      sessionId: session.id,
      actionType: action.type,
      decision: evaluated.decision,
      reasons: evaluated.reasons,
      intentId: intent.id,
      actor: ctx.actor,
    });

    if (evaluated.decision === 'needs-approval') {
      void notifyApprovalPending({
        intentId: intent.id,
        agentId: ctx.agentId,
        actionType: action.type,
        reason: evaluated.reasons[0] ?? 'Approval required',
        createdAt: intent.createdAt,
      });
    }

    return {
      decision: evaluated.decision,
      reasons: evaluated.reasons,
      intentId: intent.id,
      created: true,
      payload: intent.payload,
      violation: evaluated.violation,
    };
  };
  return store ? authorize(store) : db().transaction(authorize);
}

export async function recordRequestUsage(
  store: Tx,
  agentId: string,
  today: string,
  spendMicros: bigint,
  requests: number,
) {
  await store
    .insert(usageCounters)
    .values([
      { agentId, period: 'day', periodStart: today, spendMicros, requests },
      { agentId, period: 'month', periodStart: `${today.slice(0, 7)}-01`, spendMicros, requests },
    ])
    .onConflictDoUpdate({
      target: [usageCounters.agentId, usageCounters.period, usageCounters.periodStart],
      set: {
        spendMicros: sql`${usageCounters.spendMicros} + ${spendMicros}`,
        requests: sql`${usageCounters.requests} + ${requests}`,
      },
    });
}

/** Check the current budgets and reserve before dispatch, under the same agent lock as Stop. */
export async function reserveRequestQuota(
  agentId: string,
  upperBoundMicros?: number,
  execution?: {
    /** When set with token, reservation is scoped to a session this worker holds. */
    sessionId?: string;
    token?: string;
    signal?: AbortSignal;
    requiredTool?: string;
    /**
     * Provider calls covered by this reservation (tool loops may issue several).
     * Defaults to 1. Request counters and request-cap checks use this value.
     */
    providerCalls?: number;
  },
) {
  const requestedMicros = BigInt(upperBoundMicros ?? 0);
  const providerCalls = Math.max(1, execution?.providerCalls ?? 1);
  const outcome = await retryableStore(() =>
    db().transaction(async (tx) => {
      const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(
        0,
      );
      if (!agent || agent.lifecycle === 'stopped' || execution?.signal?.aborted) {
        throw new BudgetError('cancelled');
      }
      if (
        execution?.requiredTool &&
        (agent.lifecycle === 'paused' || !agent.enabledTools.includes(execution.requiredTool))
      ) {
        throw new BudgetError('cancelled');
      }
      if (
        execution?.sessionId &&
        (agent.lifecycle === 'paused' ||
          !(await ownsSession(tx, agentId, execution.sessionId, execution.token)))
      )
        throw new BudgetError('cancelled');
      const budgets = parseBudgets(agent.budgets);
      const today = new Date().toISOString().slice(0, 10);
      const monthStart = `${today.slice(0, 7)}-01`;
      const counters = await tx
        .select()
        .from(usageCounters)
        .where(eq(usageCounters.agentId, agentId));
      const day =
        counters.find((row) => row.period === 'day' && row.periodStart === today) ?? emptyUsage();
      const month =
        counters.find((row) => row.period === 'month' && row.periodStart === monthStart) ??
        emptyUsage();
      if (upperBoundMicros === undefined && hasSpendCap(budgets))
        throw new BudgetError('unknown-price');

      const violation = checkRequestBudgets(
        { budgets, day, month },
        requestedMicros,
        providerCalls,
      );
      if (violation) throw new BudgetError(violation);
      await recordRequestUsage(tx, agentId, today, requestedMicros, providerCalls);
      return { today, reservedMicros: requestedMicros, reservedRequests: providerCalls };
    }),
  );

  // Keep the full reservation after ambiguous failures or missing costs. Settlement is attempted
  // once per dispatch, so a connection loss during commit cannot double-apply the adjustment.
  const settle = async (billedMicros: number, actualProviderCalls?: number) => {
    const spendAdjustment = BigInt(billedMicros) - outcome.reservedMicros;
    // Release unused request slots once the generation-step count is known.
    const requestAdjustment =
      actualProviderCalls === undefined
        ? 0
        : Math.max(0, actualProviderCalls) - outcome.reservedRequests;
    if (spendAdjustment !== BigInt(0) || requestAdjustment !== 0) {
      await db().transaction((tx) =>
        recordRequestUsage(tx, agentId, outcome.today, spendAdjustment, requestAdjustment),
      );
    }
  };
  return Object.assign(settle, { reservedMicros: outcome.reservedMicros });
}

/** Pure evaluation helper for unit tests without persistence. */
export function evaluateActionForTest(
  ctx: Omit<
    PolicyContext,
    | 'actor'
    | 'agentId'
    | 'usage'
    | 'approvalTools'
    | 'approvalSpendCents'
    | 'approvalExpiresAfterHours'
    | 'consentRequiredTools'
    | 'executionContext'
  > & {
    usage?: PolicyContext['usage'];
    approvalTools?: string[];
    approvalSpendCents?: number | null;
    approvalExpiresAfterHours?: number | null;
    consentRequiredTools?: ConsentScope[];
    executionContext?: ExecutionContext;
  },
  action: CandidateAction,
  options?: { skipApproval?: boolean; consentFailure?: string | null },
) {
  return evaluateCandidate(
    {
      actor: 'test',
      agentId: '00000000-0000-0000-0000-000000000000',
      executionContext: ctx.executionContext ?? 'standard',
      approvalTools: ctx.approvalTools ?? [],
      approvalSpendCents: ctx.approvalSpendCents ?? null,
      approvalExpiresAfterHours: ctx.approvalExpiresAfterHours ?? null,
      consentRequiredTools: ctx.consentRequiredTools ?? [],
      usage: ctx.usage ?? {
        ...emptyUsage(),
        month: emptyUsage(),
      },
      ...ctx,
    },
    action,
    options?.consentFailure ?? null,
    false,
    options,
  );
}
