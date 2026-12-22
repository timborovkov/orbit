import 'server-only';

import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { audit, controls, templates } from '@/lib/schema';
import type { ToolDefaults } from '@/lib/starting-tools';

const stale = {
  error: 'Access changed since you opened this page. Refresh and review your changes.',
};
export async function persistToolDefaults(
  actor: string,
  templateId: string | null,
  revision: number,
  defaults: ToolDefaults,
) {
  return db().transaction(async (tx) => {
    const [saved] = templateId
      ? await tx
          .update(templates)
          .set({ toolDefaults: defaults, revision: revision + 1 })
          .where(and(eq(templates.id, templateId), eq(templates.revision, revision)))
          .returning({ revision: templates.revision })
      : await tx
          .update(controls)
          .set({ toolDefaults: defaults, toolDefaultsRevision: revision + 1 })
          .where(and(eq(controls.id, 1), eq(controls.toolDefaultsRevision, revision)))
          .returning({ revision: controls.toolDefaultsRevision });
    if (!saved) return stale;
    await tx.insert(audit).values({
      actor,
      action: `Updated ${templateId ?? 'workspace'} starting tools to revision ${saved.revision}`,
    });
    return { message: 'Starting tools saved.' };
  });
}
