import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { changedParts } from '@/lib/configuration-changes';
import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { activeConfig, configurationActivated } from '@/lib/runtime/sessions/mission';
import { agents, audit, configurations, configurationTags } from '@/lib/schema';
import { lockConfiguration } from '@/lib/server/workspace-mutations';

export async function versionSummaries(agentId?: string) {
  await requireAdmin();
  return db()
    .select({
      id: configurations.id,
      agentId: configurations.agentId,
      version: configurations.version,
      name: sql<string>`${configurations.config}->>'name'`,
      tags: sql<
        string[]
      >`array(select name from configuration_tags where configuration_id = ${configurations.id} order by name)`,
    })
    .from(configurations)
    .where(agentId ? eq(configurations.agentId, agentId) : undefined)
    .orderBy(desc(configurations.version));
}

export async function versionSnapshots(agentId: string, ids: string[]) {
  await requireAdmin();
  return db()
    .select()
    .from(configurations)
    .where(and(eq(configurations.agentId, agentId), inArray(configurations.id, ids)));
}

const historyPage = 20;

/** Saved versions, newest first, each with what it changed from the one before. */
export async function versionHistory(agentId: string, page: number) {
  await requireAdmin();
  const rows = await db()
    .select({
      id: configurations.id,
      version: configurations.version,
      actor: configurations.actor,
      createdAt: configurations.createdAt,
      config: configurations.config,
      approvalSettings: configurations.approvalSettings,
    })
    .from(configurations)
    .where(eq(configurations.agentId, agentId))
    .orderBy(desc(configurations.version))
    .limit(historyPage + 1)
    .offset((page - 1) * historyPage);
  return {
    items: rows.slice(0, historyPage).map(({ config: _, approvalSettings: __, ...row }, index) => {
      const earlier = rows.at(index + 1);
      return { ...row, changed: earlier && changedParts(earlier, rows[index]) };
    }),
    hasMore: rows.length > historyPage,
  };
}

export async function getVersionAgent(id: string) {
  await requireAdmin();
  return (
    await db()
      .select({ name: agents.name, pin: agents.pinnedConfigurationId })
      .from(agents)
      .where(eq(agents.id, id))
  )[0];
}

export type RefOperation = 'create' | 'move' | 'remove' | 'pin' | 'follow';
export async function changeRef(
  actor: string,
  agentId: string,
  op: RefOperation,
  target: string,
  expected: string | null,
  name: string,
) {
  return db().transaction(async (tx) => {
    const latest = await lockConfiguration(tx, agentId);
    if (!latest) return 'Agent unavailable.';
    const [version] = await tx
      .select()
      .from(configurations)
      .where(and(eq(configurations.agentId, agentId), eq(configurations.id, target)));
    if (!version) return 'Version unavailable.';
    let detail: string;
    if (op === 'pin' || op === 'follow') {
      if (
        latest.agent.pinnedConfigurationId !== expected ||
        (op === 'follow' && target !== latest.id)
      )
        return 'Selection changed. Review the current versions.';
      const previous = await activeConfig(tx, agentId);
      await tx
        .update(agents)
        .set({
          pinnedConfigurationId: op === 'pin' ? target : null,
          draftHold: false,
          name: version.config.name,
          mission: version.config.mission,
          ...version.approvalSettings,
        })
        .where(eq(agents.id, agentId));
      if (previous)
        await configurationActivated(tx, agentId, previous, version.config, version.version);
      if (canAcceptBackgroundWork(latest.agent.lifecycle)) {
        await scheduleChannelWork(tx, agentId, configSchema.parse(version.config));
      }
      detail = op === 'pin' ? 'Pinned' : 'Following latest at';
    } else {
      const predicate = and(
        eq(configurationTags.agentId, agentId),
        eq(configurationTags.name, name),
      );
      const [tag] = await tx.select().from(configurationTags).where(predicate);
      if (op === 'create') {
        if (tag) return 'This tag already exists.';
        await tx.insert(configurationTags).values({ agentId, name, configurationId: target });
      } else {
        if (!tag || tag.configurationId !== expected)
          return 'Tag changed. Review its current target.';
        if (op === 'remove') await tx.delete(configurationTags).where(predicate);
        else await tx.update(configurationTags).set({ configurationId: target }).where(predicate);
      }
      detail = `${op} tag ${name}${expected ? ' from ' + expected : ''} ·`;
    }
    await tx
      .insert(audit)
      .values({ actor, action: `${agentId}: ${detail} v${version.version} (${target})` });
    return null;
  });
}
