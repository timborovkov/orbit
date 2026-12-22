import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { getAgentPulse } from '@/lib/server/agent-queries';

/** Keeps a page about an agent's work current: soon while it works, else at its next known time. */
export async function AgentRefresh({ id, lifecycle }: { id: string; lifecycle: LifecycleState }) {
  const { busy, awake, nextAt } = await getAgentPulse(id);
  if (busy) return <PendingRunRefresh active />;
  // Nothing happens to a paused agent by itself.
  if (!canAcceptBackgroundWork(lifecycle)) return null;
  if (awake || (nextAt && nextAt <= new Date()))
    return <PendingRunRefresh active intervalMs={5000} />;
  return <PendingRunRefresh active={false} refreshAt={nextAt} />;
}
