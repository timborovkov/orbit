import { and, eq, sql } from 'drizzle-orm';

import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { configurations } from '@/lib/schema';
import { DEMO_ACTOR, DEMO_AGENTS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const routinesModule: SeedModule = {
  name: 'routines',
  async apply({ tx }) {
    await tx
      .update(configurations)
      .set({
        config: sql`${configurations.config} || jsonb_build_object('routines', jsonb_build_object(
        ${EMAIL_REPLY_ROUTINE}::text, jsonb_build_object('delaySeconds', 60, 'mode', 'approval')
      ))`,
      })
      .where(
        and(eq(configurations.agentId, DEMO_AGENTS.sarah), eq(configurations.actor, DEMO_ACTOR)),
      );
  },
};
