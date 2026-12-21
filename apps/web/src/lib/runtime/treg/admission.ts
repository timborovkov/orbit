import { eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { authorizeAction, type CandidateAction, type PolicyContext } from '@/lib/policy/gateway';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import { agentTregKey } from '@/lib/runtime/treg/catalog';
import { tregAllowance } from '@/lib/runtime/treg/usage';
import { actionIntents, tregUsage } from '@/lib/schema';

export async function admitTreg(policy: PolicyContext, action: CandidateAction) {
  return db().transaction(async (tx) => {
    const available = await tregAllowance(tx, policy.agentId);
    let key: string | undefined;
    try {
      key = await agentTregKey(tx, policy.agentId);
    } catch {
      key = undefined;
    }
    const decision = await authorizeAction(
      policy,
      { ...action, tregCredentialReady: Boolean(key), tregBudgetBlocked: available === 0 },
      tx,
    );
    const ceiling = available;
    if (decision.created && decision.decision === 'allow' && action.readOnly)
      await tx.insert(tregUsage).values({
        intentId: decision.intentId,
        agentId: policy.agentId,
        reservedMicro: ceiling ?? 1_000_000,
      });
    if (!action.readOnly && decision.created && decision.decision === 'allow') {
      const [intent] = await tx
        .select()
        .from(actionIntents)
        .where(eq(actionIntents.id, decision.intentId));
      await enqueueOutbound(tx, intent, policy.actor);
    }
    return { key, ceiling, decision };
  });
}
