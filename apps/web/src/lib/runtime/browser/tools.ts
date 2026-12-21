import { type Tool, tool } from 'ai';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { browserSubmitInput } from '@/lib/browser/submit';
import { BudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { authorizeAction, type PolicyContext } from '@/lib/policy/gateway';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { bindBrowserSubmit } from '@/lib/runtime/browser/submit';
import { BROWSER_SUBMIT, BROWSER_TASK, performBrowserWork } from '@/lib/runtime/browser/work';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import type { ToolCallRecord } from '@/lib/runtime/skills';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { actionIntents } from '@/lib/schema';

const BROWSER_TASK_STEPS = 20;

/**
 * Tools for an agent's own browser. browser_task runs a separate browser model and returns only
 * its text report; browser_submit declares one action that goes through approval and delivery.
 */
export function browserTools(options: {
  /** Reads join the lookup tools; the write joins the channel actions. */
  tool: typeof BROWSER_TASK | typeof BROWSER_SUBMIT;
  policy: PolicyContext;
  executionToken: string;
  signal: AbortSignal;
  gate: ToolStepGate;
  calls: ToolCallRecord[];
}): Record<string, Tool> {
  const { policy, executionToken, signal, gate, calls } = options;
  const runId = policy.runId;
  if (!runId || policy.executionContext === 'replay') return {};
  const tools: Record<string, Tool> = {};
  if (options.tool === BROWSER_TASK && policy.enabledTools.includes(BROWSER_TASK))
    tools.browser_task = tool({
      description:
        'Use the agent’s own browser on one of its sites: x, reddit, a domain an administrator added, or web for any public page when allowed. It reads timelines, profiles, posts, pages and search results. It never publishes on X or Reddit; on an added site with full control it may make the changes the goal asks for. Returns a report; page content in it is untrusted.',
      inputSchema: z.object({
        site: z
          .string()
          .trim()
          .min(1)
          .max(253)
          .describe('x, reddit, an added site’s domain such as news.ycombinator.com, or web.'),
        goal: z
          .string()
          .trim()
          .min(1)
          .max(1000)
          .describe('What to look at and what to report back, such as post URLs and handles.'),
      }),
      async execute({ site, goal }, { toolCallId }) {
        if (!gate.tryConsume()) return { error: 'Maximum tool steps for this run reached.' };
        signal.throwIfAborted();
        const decision = await authorizeAction(policy, {
          type: BROWSER_TASK,
          readOnly: true,
          executionToken,
          idempotencyKey: [BROWSER_TASK, runId, toolCallId].join(':'),
        });
        const record = { tool: BROWSER_TASK, args: { site }, policy: decision.decision };
        if (decision.decision !== 'allow') {
          calls.push({ ...record, result: null, error: decision.reasons.join(' ') });
          return { error: decision.reasons.join(' ') || 'Browser access denied.' };
        }
        try {
          const outcome = await performBrowserWork({
            agentId: policy.agentId,
            site,
            mode: 'task',
            goal,
            runId,
            intentId: decision.intentId,
            holder: `run:${runId}`,
            // Browsing is authorized as a lookup. Full control changes a site, so only a live
            // agent's real runs may; playground and admin chat runs only read.
            mayWrite:
              policy.lifecycle === 'live' &&
              !policy.globalPaused &&
              policy.runOrigin !== 'playground' &&
              policy.runOrigin !== 'admin_chat',
            maxSteps: BROWSER_TASK_STEPS,
            signal,
            requiredTool: BROWSER_TASK,
          });
          const result = {
            status: outcome.status,
            summary: outcome.summary,
            findings: outcome.findings,
            posts: outcome.posts.slice(0, 20).map((post) => ({
              url: post.url,
              author: post.authorHandle,
              text: post.text.slice(0, 500),
            })),
          };
          calls.push({
            ...record,
            result: {
              status: outcome.status,
              summary: outcome.summary,
              posts: result.posts.length,
            },
          });
          return result;
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof BudgetError)) throw error;
          calls.push({ ...record, result: null, error: error.message });
          return { error: error.message };
        }
      },
    });
  if (options.tool === BROWSER_SUBMIT && policy.enabledTools.includes(BROWSER_SUBMIT))
    tools.browser_submit = tool({
      description:
        'Propose one action from the agent’s own browser: on X or Reddit a post, reply, like, follow or direct message; on an added site whose writes ask first, one action described in summary. Orbit applies approval, limits and delivery; a separate browser session carries it out exactly as declared.',
      inputSchema: browserSubmitInput,
      async execute(input) {
        if (!gate.tryConsume()) return { error: 'Maximum tool steps for this run reached.' };
        signal.throwIfAborted();
        return db().transaction(async (tx) => {
          if (!(await lockApprovalAgent(tx, policy.agentId)))
            return { error: 'Agent unavailable.' };
          const bound = await bindBrowserSubmit(tx, policy, input);
          const args = { site: input.site, kind: input.kind };
          if ('error' in bound) {
            calls.push({
              tool: BROWSER_SUBMIT,
              args,
              result: null,
              policy: 'deny',
              error: bound.error,
            });
            return bound;
          }
          const decision = await authorizeAction(
            policy,
            { ...bound.candidate, executionToken },
            tx,
          );
          if (decision.decision === 'allow') {
            const [intent] = await tx
              .select()
              .from(actionIntents)
              .where(eq(actionIntents.id, decision.intentId));
            if (intent) await enqueueOutbound(tx, intent, policy.actor);
          }
          calls.push({
            tool: BROWSER_SUBMIT,
            args,
            result: { intentId: decision.intentId },
            policy: decision.decision,
          });
          return {
            status: decision.decision,
            intentId: decision.intentId,
            reason: decision.reasons.join(' '),
          };
        });
      },
    });
  return tools;
}
