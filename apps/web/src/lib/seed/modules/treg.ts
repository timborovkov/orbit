import { and, eq, sql } from 'drizzle-orm';

import { agents } from '@/lib/schema';
import { DEMO_AGENTS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';
import type { TregOperation } from '@/lib/treg';

export const tregModule: SeedModule = {
  name: 'treg',
  async apply({ tx }) {
    const grant: TregOperation = 'treg.companies.enrich';
    await tx
      .update(agents)
      .set({ enabledTools: sql`${agents.enabledTools} || jsonb_build_array(${grant}::text)` })
      .where(and(eq(agents.id, DEMO_AGENTS.john), sql`not (${agents.enabledTools} ? ${grant})`));
  },
};
