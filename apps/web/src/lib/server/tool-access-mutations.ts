import 'server-only';

import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { agents, audit, controls, templates } from '@/lib/schema';
import type { ToolDefaults, ToolException } from '@/lib/tool-access';

const stale = {
  error: 'Access changed since you opened this page. Refresh and review your changes.',
};
export async function persistToolExceptions(
  actor: string,
  id: string,
  revision: number,
  exceptions: ToolException[],
) {
  return db().transaction(async (tx) => {
    const [saved] = await tx
      .update(agents)
      .set({ toolExceptions: exceptions, toolAccessRevision: revision + 1 })
      .where(and(eq(agents.id, id), eq(agents.toolAccessRevision, revision)))
      .returning({ id: agents.id });
    if (!saved) return stale;
    await tx.insert(audit).values({
      actor,
      action: `Updated tool exceptions for agent ${id} to revision ${revision + 1}: ${JSON.stringify(exceptions)}`,
    });
    return { message: 'Tool exceptions saved.' };
  });
}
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
