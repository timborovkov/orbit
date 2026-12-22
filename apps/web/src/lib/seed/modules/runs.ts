import { runs } from '@/lib/schema';
import { demoRuns } from '@/lib/seed/catalog';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_ACTOR } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

/** A little history from before agents worked in sessions. */
export const runsModule: SeedModule = {
  name: 'runs',
  async apply({ tx, now }) {
    for (const { id, createdOffsetMs, finishedOffsetMs, ...row } of demoRuns()) {
      const finishedAt = demoTime(now, finishedOffsetMs);
      const values = {
        ...row,
        actor: DEMO_ACTOR,
        createdAt: demoTime(now, createdOffsetMs),
        finishedAt,
        expiresAt: finishedAt,
      };
      await tx
        .insert(runs)
        .values({ id, ...values })
        .onConflictDoUpdate({ target: runs.id, set: values });
    }
  },
};
