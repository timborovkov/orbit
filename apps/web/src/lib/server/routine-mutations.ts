import 'server-only';

import { isDeepStrictEqual } from 'node:util';

import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  type AgentConfig,
  configSchema,
  configSections,
  type StoredAgentConfig,
} from '@/lib/runtime/config';
import {
  configuredRoutine,
  type RoutineSetting,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { X_MENTIONS_JOB, X_PUBLICATION_JOB } from '@/lib/runtime/x/types';
import { scheduleXWork, xPublicationSettings } from '@/lib/runtime/x/work';
import { configurations, xReplyCredentials } from '@/lib/schema';
import { applyToolGrants } from '@/lib/server/policy-mutations';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';
import { saveDmSettings } from '@/lib/server/x-dm';

function editorialSchedule(policy?: EditorialPolicy) {
  if (!policy) return;
  const { weeklyMinimum, weeklyMaximum, quiet, preferred, timezone, spacingHours } = policy;
  return { weeklyMinimum, weeklyMaximum, quiet, preferred, timezone, spacingHours };
}

function searchValues(config: StoredAgentConfig, discovery?: Partial<AgentConfig>) {
  if (!discovery) return config.xDiscoveryPaused;
  const parsed = configSchema.parse(config);
  return configSections.discovery.map((key) => parsed[key]);
}

const sends = (setting: RoutineSetting, enabled = setting.enabled) =>
  Boolean(enabled) && setting.mode !== 'disabled';

/** The routines that share the permission to reply, and whether each may use it. */
function replyRoutines(config: StoredAgentConfig, mentionsEnabled = false) {
  const mentions = configuredRoutine(config, X_REPLY_ROUTINE);
  return {
    [X_REPLY_ROUTINE]: sends(mentions, mentions.enabled ?? mentionsEnabled),
    [X_DISCOVERY_ROUTINE]: sends(
      configuredRoutine(config, X_DISCOVERY_ROUTINE),
      !config.xDiscoveryPaused && configuredXQueries(config).length > 0,
    ),
  };
}

/** What choosing how a routine works takes away: a permission that nothing uses any more. */
function unusedPermission(
  routineId: string,
  setting: RoutineSetting,
  config: StoredAgentConfig,
  mentionsEnabled?: boolean,
): Record<string, boolean> {
  if (sends(setting)) return {};
  if (routineId === X_PUBLISH_ROUTINE) return { [X_POST_ACTION]: false };
  const replying = replyRoutines(config, mentionsEnabled);
  return routineId in replying && !Object.values(replying).some(Boolean)
    ? { [X_REPLY_ACTION]: false }
    : {};
}

export async function persistRoutineSetting(
  actor: string,
  agentId: string,
  version: number,
  routineId: string,
  setting: RoutineSetting,
  {
    permissions = {},
    discovery,
    chosen = true,
  }: {
    /** What the choice allows or stops allowing, such as posting from the account. */
    permissions?: Record<string, boolean>;
    /** What to search for, saved together with the search activity. */
    discovery?: Partial<AgentConfig>;
    /** Whether how it works was chosen, rather than one of its other settings changed. */
    chosen?: boolean;
  } = {},
): Promise<{ error?: string; message?: string; notice?: string }> {
  const routine = channelRoutines().find(({ id }) => id === routineId);
  if (!routine) return { error: 'Choose a built-in routine.' };
  const minimumHours = routine.publication?.minimumIntervalHours ?? 1;
  if (typeof setting.intervalHours === 'number' && setting.intervalHours < minimumHours)
    return { error: `The minimum posting interval is ${minimumHours} hours.` };
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    const [base] = await tx
      .select({ config: configurations.config })
      .from(configurations)
      .where(and(eq(configurations.agentId, agentId), eq(configurations.version, version)));
    // A save elsewhere moves the version on. Only a change to this same routine is a conflict.
    if (
      !current ||
      !base ||
      !isDeepStrictEqual(
        [configuredRoutine(base.config, routineId), searchValues(base.config, discovery)],
        [configuredRoutine(current.config, routineId), searchValues(current.config, discovery)],
      )
    )
      return { error: 'These settings were changed in another tab. Reload before saving.' };
    const [connection] = await tx
      .select()
      .from(xReplyCredentials)
      .where(eq(xReplyCredentials.agentId, agentId));
    // Its choice lives on the connection, where the conflict check above cannot see it.
    if (routineId === X_DM_ROUTINE && chosen) {
      if (!connection || connection.revokedAt) return { error: 'Connect an X account first.' };
      const result = await saveDmSettings(
        actor,
        agentId,
        connection.connectionId,
        setting.enabled ?? false,
        setting.mode ?? 'disabled',
        tx,
      );
      if ('error' in result) return result;
    }
    const previous =
      routineId === X_PUBLISH_ROUTINE && connection
        ? await xPublicationSettings(tx, connection)
        : undefined;
    // Permissions apply at once, so a pinned agent's running version must not receive them.
    const active = current.agent.draftHold || !current.agent.pinnedConfigurationId;
    const config: StoredAgentConfig = {
      ...current.config,
      ...discovery,
      ...(routineId === X_DISCOVERY_ROUTINE ? { xDiscoveryPaused: !setting.enabled } : {}),
      routines: {
        ...current.config.routines,
        [routineId]: {
          ...configuredRoutine(current.config, routineId),
          ...(routineId === X_DM_ROUTINE ? { delaySeconds: setting.delaySeconds } : setting),
        },
      },
    };
    const grants = {
      ...permissions,
      ...(chosen
        ? unusedPermission(routineId, setting, config, connection?.mentionsEnabled)
        : undefined),
    };
    // The other reply routine shares this permission. It could not send until now, so it asks.
    if (active && grants[X_REPLY_ACTION] && !current.agent.enabledTools.includes(X_REPLY_ACTION)) {
      for (const id of [X_REPLY_ROUTINE, X_DISCOVERY_ROUTINE]) {
        const other = configuredRoutine(config, id);
        if (id !== routineId && other.mode !== 'disabled')
          config.routines = { ...config.routines, [id]: { ...other, mode: 'approval' } };
      }
    }
    await saveNextConfiguration(tx, actor, current, config, {
      resetDiscovery: Boolean(discovery),
    });
    if (active) await applyToolGrants(tx, actor, agentId, grants);
    if (active && connection && canAcceptBackgroundWork(current.agent.lifecycle)) {
      if (
        routineId === X_PUBLISH_ROUTINE &&
        previous &&
        (previous.intervalHours !== setting.intervalHours ||
          (!setting.intervalHours &&
            !isDeepStrictEqual(
              editorialSchedule(previous.editorialPolicy),
              editorialSchedule(setting.editorialPolicy),
            ))) &&
        setting.enabled &&
        previous.enabled
      )
        await scheduleXWork(tx, agentId, true, X_PUBLICATION_JOB);
      if (routineId === X_REPLY_ROUTINE && !setting.enabled)
        await scheduleXWork(tx, agentId, true, X_MENTIONS_JOB);
    }
    return {
      message: 'Changes saved.',
      notice: active
        ? undefined
        : 'Saved in a new version. This agent runs an older one, so nothing changes until you switch.',
    };
  });
}
