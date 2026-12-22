import type { Tx } from '@/lib/db';
import { browserChannel } from '@/lib/runtime/channels/browser';
import { emailChannel } from '@/lib/runtime/channels/email';
import type {
  ChannelAction,
  ChannelAdapter,
  ChannelJobHandler,
} from '@/lib/runtime/channels/types';
import { xChannel } from '@/lib/runtime/channels/x';
import { xDmChannel } from '@/lib/runtime/channels/x-dm';
import type { AgentConfig } from '@/lib/runtime/config';
import type { ModelChannel } from '@/lib/runtime/model-profiles';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { X_ENGAGE_GRANT } from '@/lib/runtime/x/reply-input';
import { isCatalogCapability } from '@/lib/treg';

const channels = new Map<string, ChannelAdapter>();
const reservedChannelIds = new Set(['channel', 'commitments', 'discovery', 'playground', 'replay']);

export function registerChannel(adapter: ChannelAdapter) {
  if (
    !/^[a-z][a-z0-9_-]{0,39}$/.test(adapter.id) ||
    channels.has(adapter.id) ||
    reservedChannelIds.has(adapter.id)
  ) {
    throw new Error('Channel must have a unique identifier.');
  }
  const actionIds = adapter.actions?.map(({ type }) => type) ?? [];
  if (
    new Set(actionIds).size !== actionIds.length ||
    actionIds.some(
      (type) =>
        !type.startsWith(`${adapter.id}.`) ||
        !/^[a-z][a-z0-9._-]{1,79}$/.test(type) ||
        channelAction(type),
    )
  ) {
    throw new Error('Channel actions must have unique, channel-qualified identifiers.');
  }
  const actionKeys = new Set(actionIds);
  const routineIds = (adapter.routines ?? []).map(({ id }) => id);
  const responseActions = (adapter.routines ?? []).flatMap(({ trigger, action }) =>
    trigger === 'inbound' && action ? [action] : [],
  );
  if (
    new Set(routineIds).size !== routineIds.length ||
    new Set(responseActions).size !== responseActions.length ||
    adapter.routines?.some(
      ({ id, action }) =>
        !id.startsWith(adapter.id + '.') ||
        !/^[a-z][a-z0-9_.-]{1,79}$/.test(id) ||
        (action && !actionKeys.has(action)),
    )
  )
    throw new Error('Channel routines need unique channel-qualified IDs and registered actions.');
  if (
    adapter.followUp &&
    (adapter.run.mode !== 'draft' ||
      !adapter.actions?.some((action) => action.type === adapter.followUp?.actionType))
  ) {
    throw new Error('Channel follow-ups require a draft profile and a registered action.');
  }
  channels.set(adapter.id, adapter);
  return () => {
    channels.delete(adapter.id);
  };
}

registerChannel(emailChannel);
registerChannel(xChannel);
registerChannel(xDmChannel);
registerChannel(browserChannel);

export function channelAdapter(id: string | null | undefined) {
  return id ? channels.get(id) : undefined;
}

export function channelRoutines() {
  return [...channels.values()].flatMap(({ publication, routines }) =>
    (routines ?? []).map((routine) => ({
      ...routine,
      publication:
        routine.trigger === 'schedule' && routine.action === publication?.actionType
          ? publication
          : undefined,
    })),
  );
}

export function channelModelOptions(): ModelChannel[] {
  return [...channels.values()].flatMap(({ id, label, run }) =>
    run.stages.length ? [{ id, label: run.modelLabel ?? label, stages: run.stages }] : [],
  );
}

export function channelLabel(id: string) {
  return channelAdapter(id)?.label ?? id;
}

export function channelItemHref(channel: string | null, providerId: string | null) {
  return providerId
    ? (channelAdapter(channel)?.activity?.externalHref?.(providerId) ?? null)
    : null;
}

export function channelForRun(run: { origin: string; channel?: string | null }) {
  if (run.channel) return channelAdapter(run.channel);
  return [...channels.values()].find((adapter) => adapter.legacyOrigin === run.origin);
}

export function channelAction(
  type: string,
): { channel: string; action: ChannelAction } | undefined {
  if (isCatalogCapability(type) && type.startsWith('treg.write.'))
    return {
      channel: 'treg',
      action: {
        type,
        provider: 'treg',
        alwaysRequiresApproval: false,
        requiresDispatchMarker: true,
        reserveDispatch: async (...args) =>
          (await import('@/lib/runtime/treg/delivery')).reserveTregWrite(...args),
        releaseBeforeSend: async (...args) =>
          (await import('@/lib/runtime/treg/delivery')).releaseTregWrite(...args),
        prepareDelivery: async (...args) =>
          (await import('@/lib/runtime/treg/delivery')).prepareTregDelivery(...args),
      },
    };
  return [...channels.values()]
    .flatMap((adapter) =>
      (adapter.actions ?? []).map((action) => ({ channel: adapter.id, action })),
    )
    .find(({ action }) => action.type === type);
}

export function channelActivityActions() {
  return [...channels.values()].flatMap(({ actions }) =>
    (actions ?? []).filter(({ activity }) => activity).map(({ type }) => type),
  );
}

/** Every action on a channel that an administrator can ask to see first. */
export function channelGrantOptions() {
  const actions = [...channels.values()].flatMap((adapter) =>
    (adapter.actions ?? []).map((action) => ({
      type: action.type,
      label: action.label ?? `${adapter.label} · ${action.type.slice(adapter.id.length + 1)}`,
      alwaysRequiresApproval: action.alwaysRequiresApproval,
    })),
  );
  // Joining in uninvited is delivered as a reply, but it is allowed and reviewed on its own.
  return [...actions, { type: X_ENGAGE_GRANT, label: 'X · engage', alwaysRequiresApproval: false }];
}

export function channelRunJobTypes(defaultType: string) {
  return [
    defaultType,
    ...new Set([...channels.values()].flatMap(({ run }) => (run.jobType ? [run.jobType] : []))),
  ];
}

export function channelOutboundJobTypes() {
  return [
    CHANNEL_OUTBOUND_JOB,
    ...new Set(
      [...channels.values()].flatMap(({ actions }) =>
        (actions ?? []).flatMap(({ jobType }) => (jobType ? [jobType] : [])),
      ),
    ),
  ];
}

export function channelJobs(workerId: string, reservedTypes: string[]) {
  const seen = new Set(reservedTypes);
  const handlers = new Map<string, ChannelJobHandler>();
  for (const adapter of channels.values()) {
    for (const [type, handler] of Object.entries(adapter.jobs?.(workerId) ?? {})) {
      if (seen.has(type)) throw new Error(`Duplicate worker job type ${type}.`);
      seen.add(type);
      handlers.set(type, handler);
    }
  }
  return Object.fromEntries(handlers);
}

export async function scheduleChannelWork(tx: Tx, agentId: string, config: AgentConfig) {
  await Promise.all(
    [...channels.values()].flatMap(({ schedule }) =>
      schedule ? [schedule(tx, agentId, config)] : [],
    ),
  );
}

export function channelProposalTypes(
  adapter: ChannelAdapter | undefined,
  sourceKind: unknown,
  enabledTools: readonly string[],
) {
  if (adapter?.run.mode !== 'evaluate') return undefined;
  return (
    adapter.run.selectProposalTypes?.(sourceKind, enabledTools) ??
    adapter.run.proposalTypes ??
    adapter.actions?.map(({ type }) => type) ??
    []
  );
}
