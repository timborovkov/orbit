import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { X_PUBLICATION_JOB } from '@/lib/runtime/x/types';
import { scheduleXWork, xPublicationSettings } from '@/lib/runtime/x/work';
import {
  agents,
  audit,
  configurations,
  configurationTags,
  discoveryCursors,
  xReplyCredentials,
} from '@/lib/schema';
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
      const [connection] = await tx
        .select()
        .from(xReplyCredentials)
        .where(eq(xReplyCredentials.agentId, agentId));
      const previous = connection ? await xPublicationSettings(tx, connection) : undefined;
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
      await tx
        .update(discoveryCursors)
        .set({ untilId: null, highWaterId: null })
        .where(and(eq(discoveryCursors.agentId, agentId), eq(discoveryCursors.provider, 'x')));
      if (canAcceptBackgroundWork(latest.agent.lifecycle)) {
        if (connection && previous?.enabled) {
          const next = await xPublicationSettings(tx, connection);
          if (next.enabled && next.intervalHours !== previous.intervalHours)
            await scheduleXWork(tx, agentId, true, X_PUBLICATION_JOB);
        }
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
