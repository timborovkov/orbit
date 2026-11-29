import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import type { PolicyContext } from '@/lib/policy/gateway';
import { actionIntents, agents, runs } from '@/lib/schema';
import { matchingException } from '@/lib/tool-access';

// Transition under the same agent lock as tool dispatch. A run cannot use a restricted
// lookup first and then reuse its result to propose an introduction.
export async function startIntroductionWork(tx: Tx, policy: PolicyContext, token: string) {
  const [agent] = await tx
    .select({ rules: agents.toolExceptions })
    .from(agents)
    .where(eq(agents.id, policy.agentId))
    .for('update');
  if (!agent || !policy.runId) return 'The originating run is unavailable.';
  const [run] = await tx
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.id, policy.runId),
        eq(runs.agentId, policy.agentId),
        eq(runs.executionToken, token),
        eq(runs.status, 'running'),
        sql`${runs.expiresAt}>now()`,
      ),
    )
    .for('update');
  if (!run) return 'The originating run is unavailable.';
  if (run.introductionWork || run.toolFlow === 'introductions') return;
  if (agent.rules.some((rule) => rule.flow === 'introductions')) {
    const prior = await tx
      .select({
        type: actionIntents.actionType,
        stage: actionIntents.toolStage,
        payload: actionIntents.payload,
      })
      .from(actionIntents)
      .where(
        and(
          eq(actionIntents.agentId, policy.agentId),
          eq(actionIntents.runId, run.id),
          eq(actionIntents.decision, 'allow'),
        ),
      );
    const used = prior.some((call) => {
      const context = {
        ...policy.toolContext,
        flow: 'introductions' as const,
        stage: call.stage ?? ('main' as const),
      };
      const id =
        call.type === 'load_skill' && typeof call.payload.name === 'string'
          ? 'skill:' + call.payload.name
          : call.type;
      return (
        matchingException(agent.rules, id, context) ||
        matchingException(agent.rules, call.type, context)
      );
    });
    if (used)
      return 'This run already used a tool excluded from introductions. Start a fresh introduction task.';
  }
  await tx.update(runs).set({ introductionWork: true }).where(eq(runs.id, run.id));
  return;
}
