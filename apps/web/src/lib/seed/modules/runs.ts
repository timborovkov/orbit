import { runs } from '@/lib/schema';
import { demoRuns } from '@/lib/seed/catalog';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_ACTOR } from '@/lib/seed/ids';
import { overwrite } from '@/lib/seed/overwrite';
import type { SeedModule } from '@/lib/seed/types';

/** A little history from before agents worked in sessions. */
export const runsModule: SeedModule = {
  name: 'runs',
  async apply({ tx, now }) {
    const rows = demoRuns().map(({ createdOffsetMs, finishedOffsetMs, ...row }) => {
      const finishedAt = demoTime(now, finishedOffsetMs);
      return {
        ...row,
        actor: DEMO_ACTOR,
        createdAt: demoTime(now, createdOffsetMs),
        finishedAt,
        expiresAt: finishedAt,
      };
    });
    await tx
      .insert(runs)
      .values(rows)
      .onConflictDoUpdate({
        target: runs.id,
        set: overwrite(runs, [
          'agentId',
          'configurationId',
          'input',
          'recipients',
          'status',
          'result',
          'actor',
          'createdAt',
          'finishedAt',
          'expiresAt',
        ]),
      });
  },
};
