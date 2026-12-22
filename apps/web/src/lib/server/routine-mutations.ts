import 'server-only';

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { type ActivityMode, routinePermissions } from '@/lib/routine-permissions';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { type AgentConfig, configSchema, type StoredAgentConfig } from '@/lib/runtime/config';
import {
  configuredRoutine,
  EMAIL_REPLY_ROUTINE,
  type RoutineSetting,
  X_DM_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { tellMission } from '@/lib/runtime/sessions/mission';
import { X_MENTIONS_JOB } from '@/lib/runtime/x/types';
import { scheduleXWork } from '@/lib/runtime/x/work';
import { configurations, xReplyCredentials } from '@/lib/schema';
import { applyToolGrants } from '@/lib/server/policy-mutations';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';
import { saveDmSettings } from '@/lib/server/x-dm';

const dmModes = { off: 'disabled', read: 'disabled', ask: 'approval', auto: 'automatic' } as const;

/** Which part of a saved configuration a form was filled from. */
function startedFrom(config: StoredAgentConfig, routineId: string, shared: Partial<AgentConfig>) {
  const parsed = configSchema.parse(config);
  return [
    configuredRoutine(config, routineId),
    Object.keys(shared).map((key) => parsed[key as keyof AgentConfig]),
  ];
}

/**
 * Save how a kind of work is done and, when `choice` is given, how much of it the agent may do.
 * Changing a setting never gives a permission.
 */
export async function persistRoutineSetting(
  actor: string,
  agentId: string,
  version: number,
  routineId: string,
  setting: RoutineSetting,
  {
    choice,
    grants,
    shared = {},
  }: {
    choice?: ActivityMode;
    /** Following has two permissions, which are chosen one by one. */
    grants?: Record<string, boolean>;
    /** Settings that belong to the agent as a whole, such as its limits and searches. */
    shared?: Partial<AgentConfig>;
  } = {},
): Promise<{ error?: string; message?: string; notice?: string }> {
  const permissions = routinePermissions[routineId];
  const permitted = new Set(permissions);
  if (!permissions || !channelRoutines().some(({ id }) => id === routineId))
    return { error: 'Choose a built-in routine.' };
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    const [base] = await tx
      .select({ config: configurations.config })
      .from(configurations)
      .where(and(eq(configurations.agentId, agentId), eq(configurations.version, version)));
    // A save elsewhere moves the version on. Only a change to the same settings is a conflict.
    if (
      !current ||
      !base ||
      !isDeepStrictEqual(
        startedFrom(base.config, routineId, shared),
        startedFrom(current.config, routineId, shared),
      )
    )
      return { error: 'These settings were changed in another tab. Reload before saving.' };
    const { agent } = current;
    // Permissions apply at once, so a pinned agent's running version must not receive them.
    const active = agent.draftHold || !agent.pinnedConfigurationId;
    const allowed = choice === 'ask' || choice === 'auto';
    if (routineId === X_DM_ROUTINE && choice && (active || !allowed)) {
      const [connection] = await tx
        .select()
        .from(xReplyCredentials)
        .where(eq(xReplyCredentials.agentId, agentId));
      if (!connection || connection.revokedAt) return { error: 'Connect an X account first.' };
      const result = await saveDmSettings(
        actor,
        agentId,
        connection.connectionId,
        choice !== 'off',
        dmModes[choice],
        tx,
      );
      if ('error' in result) return result;
    }
    // Only these two decide what is read for the agent. The rest is a matter of permission.
    const watches = routineId === X_REPLY_ROUTINE || routineId === EMAIL_REPLY_ROUTINE;
    const asksFirst = (current.approvalSettings ?? agent.approvalSettings).approvalTools;
    await saveNextConfiguration(
      tx,
      actor,
      current,
      {
        ...current.config,
        ...shared,
        routines: {
          ...current.config.routines,
          [routineId]: {
            ...configuredRoutine(current.config, routineId),
            ...setting,
            ...(watches && choice && { enabled: choice !== 'off' }),
          },
        },
      },
      {
        resetDiscovery: false,
        ...(allowed && {
          approvalTools:
            choice === 'ask'
              ? [...new Set([...asksFirst, ...permissions])]
              : asksFirst.filter((tool) => !permitted.has(tool)),
        }),
      },
    );
    const chosen =
      grants ??
      (choice ? Object.fromEntries(permissions.map((permission) => [permission, allowed])) : {});
    const changes = Object.fromEntries(
      Object.entries(chosen).filter(([, granted]) => active || !granted),
    );
    await applyToolGrants(tx, actor, agentId, changes);
    if (active && choice) {
      if (routineId === X_REPLY_ROUTINE && canAcceptBackgroundWork(agent.lifecycle))
        await scheduleXWork(tx, agentId, true, X_MENTIONS_JOB);
      await tellMission(tx, agentId, {
        key: `permission:${randomUUID()}`,
        source: 'orbit',
        type: 'permissions.changed',
        body: `Your administrator changed what you may do. ${permissions.join(', ')}: ${
          allowed ? (choice === 'ask' ? 'allowed, after approval' : 'allowed') : 'not allowed'
        }.`,
      });
    }
    return {
      message: 'Changes saved.',
      notice:
        active || (choice && !allowed)
          ? undefined
          : 'Saved in a new version. This agent runs an older one, so nothing changes until you switch.',
    };
  });
}
