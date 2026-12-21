import { eq } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { enqueueJob } from '@/lib/queue/jobs';
import type { EnqueueInput } from '@/lib/queue/types';
import { jobs } from '@/lib/schema';

/** Keep the existing lease and due date unless an administrator changes the schedule. */
export async function configureRoutineJob(
  tx: Tx,
  input: Omit<EnqueueInput, 'idempotencyKey'> & { idempotencyKey: string },
  enabled: boolean,
  reset: boolean,
) {
  const [existing] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.idempotencyKey, input.idempotencyKey));
  if (existing) {
    const active = existing.status === 'pending' || existing.status === 'claimed';
    if (active && enabled && !reset) return;
    await tx
      .update(jobs)
      .set({
        idempotencyKey: null,
        ...(active ? { status: 'cancelled', finishedAt: new Date() } : {}),
      })
      .where(eq(jobs.id, existing.id));
  }
  if (enabled) await enqueueJob(tx, input);
}
