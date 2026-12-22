import 'server-only';

import { isDeepStrictEqual } from 'node:util';

import { and, desc, eq, isNotNull } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { configurationDiff } from '@/lib/configuration-diff';
import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { requirePrincipalScope } from '@/lib/principal';
import { channelModelOptions, scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { type ChatConfigChanges, reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import {
  type AgentConfig,
  configSchema,
  type ConfigSection,
  configSections,
  type StoredAgentConfig,
} from '@/lib/runtime/config';
import { modelProfileIssueLabel, modelProfileIssues } from '@/lib/runtime/model-capabilities';
import { modelProfiles } from '@/lib/runtime/model-profiles';
import { environmentOpenRouterKey } from '@/lib/runtime/openrouter-key';
import { encryptCredential } from '@/lib/runtime/secrets';
import { configurationActivated, activeConfig } from '@/lib/runtime/sessions/mission';
import {
  agents,
  type ApprovalSettings,
  audit,
  configurations,
  credentials,
  discoveryCursors,
  templates,
} from '@/lib/schema';
import { loadModelCatalog } from '@/lib/server/model-catalog';

export async function validateModels(config: StoredAgentConfig, previous: StoredAgentConfig) {
  const baseline = modelProfiles(previous);
  const proposed = modelProfiles(config);
  const channels = channelModelOptions();
  const catalog =
    JSON.stringify(proposed) === JSON.stringify(baseline) ? undefined : await loadModelCatalog();
  const issues = modelProfileIssues(
    proposed,
    baseline,
    channels,
    catalog?.available ? catalog.models : [],
  );
  return issues.length
    ? [
        ...new Set(
          issues.map((issue) => `${modelProfileIssueLabel(issue, channels)} — ${issue.message}`),
        ),
      ].join(' ')
    : undefined;
}

// Internal mutations: callers must authenticate, validate inputs and supply the audit actor.
const sectionValues = (config: StoredAgentConfig, section: ConfigSection) => {
  const parsed = configSchema.parse(config);
  return configSections[section].map((key) => parsed[key]);
};

/**
 * Saves one part of the configuration on top of the latest version. The form may start from an
 * older version, as long as nobody has changed that same part since.
 */
export async function persistConfigurationSection(
  actor: string,
  agentId: string,
  version: number,
  section: ConfigSection,
  values: Partial<AgentConfig>,
) {
  const [base] = await db()
    .select({ config: configurations.config })
    .from(configurations)
    .where(and(eq(configurations.agentId, agentId), eq(configurations.version, version)));
  if (!base) return { changed: true as const };
  if (section === 'models') {
    const error = await validateModels(
      { ...configSchema.parse(base.config), ...values },
      base.config,
    );
    if (error) return { error };
  }
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    if (
      !current ||
      !isDeepStrictEqual(
        sectionValues(base.config, section),
        sectionValues(current.config, section),
      )
    )
      return { changed: true as const };
    await saveNextConfiguration(
      tx,
      actor,
      current,
      { ...configSchema.parse(current.config), ...values },
      { resetDiscovery: section === 'discovery' },
    );
    return { version: current.version + 1 };
  });
}

export async function lockConfiguration(tx: Tx, agentId: string) {
  const [agent] = await tx
    .select({
      id: agents.id,
      lifecycle: agents.lifecycle,
      pinnedConfigurationId: agents.pinnedConfigurationId,
      draftHold: agents.draftHold,
      enabledTools: agents.enabledTools,
      approvalSettings: {
        approvalTools: agents.approvalTools,
        approvalExpiresAfterHours: agents.approvalExpiresAfterHours,
        approvalOnReject: agents.approvalOnReject,
        approvalSpendCents: agents.approvalSpendCents,
      },
    })
    .from(agents)
    .where(eq(agents.id, agentId))
    .for('update');
  if (!agent) return null;
  const [current] = await tx
    .select({
      id: configurations.id,
      version: configurations.version,
      config: configurations.config,
      approvalSettings: configurations.approvalSettings,
    })
    .from(configurations)
    .where(eq(configurations.agentId, agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return current ? { ...current, agent } : null;
}

export async function saveNextConfiguration(
  tx: Tx,
  actor: string,
  current: NonNullable<Awaited<ReturnType<typeof lockConfiguration>>>,
  config: StoredAgentConfig,
  options: {
    resetDiscovery?: boolean;
    keepDraftHold?: boolean;
    /** Which actions ask first from this version on. Unchanged when left out. */
    approvalTools?: string[];
  } = {},
) {
  const { version, agent } = current;
  const agentId = agent.id;
  const approvalSettings = options.approvalTools
    ? {
        ...(current.approvalSettings ?? agent.approvalSettings),
        approvalTools: options.approvalTools,
      }
    : current.approvalSettings;
  await tx.insert(configurations).values({
    agentId,
    version: version + 1,
    config,
    approvalSettings,
    actor,
  });
  await tx
    .insert(audit)
    .values({ actor, action: `Saved configuration v${version + 1} for ${config.name}` });
  // An administrator's own save ends a pin that only held an API client's draft
  // back; the new version builds on that draft, so both take effect.
  if (agent.draftHold && !options.keepDraftHold) {
    await releaseDraftHold(tx, actor, agent, version + 1, config, approvalSettings);
    return;
  }
  if (agent.pinnedConfigurationId) return;
  await configurationActivated(tx, agentId, current.config, config, version + 1);
  // A new query can match posts above the old window's descending boundary.
  // Resume at the last completed cursor and let source-event deduplication
  // handle already-consumed matches from the interrupted window.
  if (options.resetDiscovery !== false) {
    await tx
      .update(discoveryCursors)
      .set({ untilId: null, highWaterId: null })
      .where(
        and(
          eq(discoveryCursors.agentId, agentId),
          eq(discoveryCursors.provider, 'x'),
          isNotNull(discoveryCursors.untilId),
        ),
      );
  }
  await tx
    .update(agents)
    .set({
      name: config.name,
      mission: config.mission,
      ...(options.approvalTools && { approvalTools: options.approvalTools }),
    })
    .where(eq(agents.id, agentId));

  if (canAcceptBackgroundWork(agent.lifecycle)) {
    await scheduleChannelWork(tx, agentId, configSchema.parse(config));
  }
}

/**
 * Ends a pin that held an API client's draft back, so the agent follows the
 * latest version (`version`, holding `config`) again, as Versions' follow does.
 */
export async function releaseDraftHold(
  tx: Tx,
  actor: string,
  agent: { id: string; lifecycle: LifecycleState },
  version: number,
  config: StoredAgentConfig,
  approvalSettings: ApprovalSettings | null,
) {
  const previous = await activeConfig(tx, agent.id);
  await tx
    .update(agents)
    .set({
      pinnedConfigurationId: null,
      draftHold: false,
      name: config.name,
      mission: config.mission,
      ...approvalSettings,
    })
    .where(eq(agents.id, agent.id));
  await tx
    .update(discoveryCursors)
    .set({ untilId: null, highWaterId: null })
    .where(and(eq(discoveryCursors.agentId, agent.id), eq(discoveryCursors.provider, 'x')));
  await tx.insert(audit).values({
    actor,
    action: `${agent.id}: Following latest at v${version} after an administrator save ended the draft hold`,
  });
  if (previous) await configurationActivated(tx, agent.id, previous, config, version);
  if (canAcceptBackgroundWork(agent.lifecycle))
    await scheduleChannelWork(tx, agent.id, configSchema.parse(config));
}

export async function persistTemplate(
  actor: string,
  id: string,
  revision: number,
  config: AgentConfig,
) {
  const [previous] = await db()
    .select({ config: templates.config })
    .from(templates)
    .where(and(eq(templates.id, id), eq(templates.revision, revision)));
  if (!previous) return false;
  const error = await validateModels(config, previous.config);
  if (error) return { error };
  return await db().transaction(async (tx) => {
    const rows = await tx
      .update(templates)
      .set({ config: { ...config, name: '' }, revision: revision + 1 })
      .where(and(eq(templates.id, id), eq(templates.revision, revision)))
      .returning();
    if (!rows.length) return false;
    await tx.insert(audit).values({ actor, action: `Updated template ${id} defaults` });
    return true;
  });
}

export async function persistCredential(
  actor: string,
  agentId: string,
  secret: string,
  revoke: boolean,
) {
  let encryptedKey = '';
  if (!revoke) {
    try {
      encryptedKey = encryptCredential(agentId, secret);
    } catch {
      return {
        error:
          'Set ORBIT_ENCRYPTION_KEY to a 64-character hex key on the server before saving credentials.',
      };
    }
  }
  await db().transaction(async (tx) => {
    const agent = (
      await tx.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId))
    ).at(0);
    if (revoke) await tx.delete(credentials).where(eq(credentials.agentId, agentId));
    else
      await tx
        .insert(credentials)
        .values({ agentId, encryptedKey })
        .onConflictDoUpdate({ target: credentials.agentId, set: { encryptedKey } });
    await tx.insert(audit).values({
      actor,
      action: `${revoke ? 'Revoked' : 'Replaced'} OpenRouter credential for ${agent?.name ?? 'agent'}`,
    });
  });
  if (!revoke) return { message: 'Key saved.' };
  return {
    message: environmentOpenRouterKey()
      ? 'Key removed. The agent now uses the shared one.'
      : 'Key removed.',
  };
}

async function proposedConfiguration(
  agentId: string,
  changes: ChatConfigChanges,
  version?: number,
) {
  const [base] = await db()
    .select({ version: configurations.version, config: configurations.config })
    .from(configurations)
    .where(
      and(
        eq(configurations.agentId, agentId),
        version === undefined ? undefined : eq(configurations.version, version),
      ),
    )
    .orderBy(desc(configurations.version))
    .limit(1);
  if (!base) return { error: 'Configuration not found.' };
  const proposed = reviewableChatConfig(base.config, changes);
  if (!proposed)
    return { error: 'These changes are invalid or leave the configuration unchanged.' };
  const modelError = await validateModels(proposed.config, base.config);
  return { base, proposed, modelError };
}

// These fields decide how much paid X API reading an agent does, so only admin
// credentials may preview or save them.
export const spendFields: ReadonlySet<string> = new Set([
  'xDiscoveryPaused',
  'xDiscoveryMaxPostsPerPoll',
  'xSearchQuerySettings',
  'xDiscoveryFilters',
]);
function requireChangeScope(changes: ChatConfigChanges) {
  requirePrincipalScope(changes.some(({ field }) => spendFields.has(field)) ? 'admin' : 'operate');
}

/** Field changes applied to the latest version, as the admin chat proposes them. Saves nothing. */
export async function previewConfigurationChange(agentId: string, changes: ChatConfigChanges) {
  requireChangeScope(changes);
  await requireAdmin();
  const result = await proposedConfiguration(agentId, changes);
  if (result.error !== undefined) return { error: result.error };
  const [running] = await db()
    .select({
      version: configurations.version,
      config: configurations.config,
      draftHold: agents.draftHold,
    })
    .from(agents)
    .innerJoin(configurations, eq(configurations.id, agents.pinnedConfigurationId))
    .where(eq(agents.id, agentId));
  return {
    baseVersion: result.base.version,
    diff: result.proposed.diff,
    modelError: result.modelError ?? null,
    // The change stacks on the latest version. When that version is not the
    // one running, saving also carries its unactivated changes forward.
    baseNotRunning:
      running && running.version !== result.base.version
        ? {
            runningVersion: running.version,
            reason: running.draftHold
              ? `v${result.base.version} is a draft that has not been activated.`
              : `The agent is pinned to v${running.version}.`,
            changes: configurationDiff(running.config, result.base.config),
          }
        : null,
  };
}

/**
 * Saves the next version only if `baseVersion` is still the latest one. With
 * `activate: false` the new version is a draft: an agent following the latest
 * version is pinned to the version it runs now, so an administrator activates
 * the draft from Versions.
 */
export async function saveConfigurationChange(
  actor: string,
  agentId: string,
  baseVersion: number,
  changes: ChatConfigChanges,
  { activate }: { activate: boolean },
) {
  requireChangeScope(changes);
  const result = await proposedConfiguration(agentId, changes, baseVersion);
  if (result.error !== undefined) return { error: result.error };
  if (result.modelError) return { error: result.modelError };
  const { proposed } = result;
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    if (!current || current.version !== baseVersion)
      return { error: 'The configuration changed. Preview the change again.' };
    let target = current;
    if (!activate && !current.agent.pinnedConfigurationId) {
      await tx
        .update(agents)
        .set({ pinnedConfigurationId: current.id, draftHold: true })
        .where(eq(agents.id, agentId));
      await tx.insert(audit).values({
        actor,
        action: `${agentId}: Pinned v${current.version} (${current.id}) to keep it active while v${current.version + 1} waits for activation`,
      });
      target = {
        ...current,
        agent: { ...current.agent, pinnedConfigurationId: current.id, draftHold: true },
      };
    }
    await saveNextConfiguration(tx, actor, target, proposed.config, { keepDraftHold: !activate });
    return {
      version: baseVersion + 1,
      diff: proposed.diff,
      active: !target.agent.pinnedConfigurationId,
    };
  });
}
