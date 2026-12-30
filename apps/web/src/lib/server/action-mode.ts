import 'server-only';

import { db } from '@/lib/db';
import { type ActivityMode, routinePermissions } from '@/lib/routine-permissions';
import { channelGrantOptions } from '@/lib/runtime/channels/registry';
import { applyToolGrants } from '@/lib/server/policy-mutations';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';
import { isCatalogCapability } from '@/lib/treg';

type ActionMode = Exclude<ActivityMode, 'read'>;

const inRoutines = new Set(Object.values(routinePermissions).flat());

/** Channel actions that belong to no routine and may work with or without asking. */
export const standaloneActions = () =>
  channelGrantOptions().filter(
    ({ type, alwaysRequiresApproval }) => !alwaysRequiresApproval && !inRoutines.has(type),
  );

const isLookupWrite = (type: string) => isCatalogCapability(type) && type.startsWith('treg.write.');

/**
 * Whether the agent may do one action, and whether it asks first. Every other action keeps its own
 * rule, and so do the amount and waiting time that apply to all of them.
 */
export async function persistActionMode(
  actor: string,
  agentId: string,
  { type, choice, was }: { type: string; choice: ActionMode; was: ActionMode },
): Promise<{ error?: string; message?: string; notice?: string }> {
  const lookup = isLookupWrite(type);
  if (!lookup && !standaloneActions().some((action) => action.type === type))
    return { error: 'Choose what the agent may do.' };
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    if (!current) return { error: 'Agent not found.' };
    const { agent } = current;
    const asksFirst = (current.approvalSettings ?? agent.approvalSettings).approvalTools;
    const asks = asksFirst.includes(type);
    const granted = agent.enabledTools.includes(type);
    // A paid lookup is added and removed in the catalog, which keeps its contract.
    if (lookup && (!granted || choice === 'off'))
      return { error: 'This lookup is no longer there. Reload before saving.' };
    if ((granted ? (asks ? 'ask' : 'auto') : 'off') !== was)
      return { error: 'This was changed in another tab. Reload before saving.' };
    // A save also ends the hold on a draft, whose rules the agent does not follow yet.
    const rewrites = choice !== 'off' && (agent.draftHold || asks !== (choice === 'ask'));
    if (rewrites)
      await saveNextConfiguration(tx, actor, current, current.config, {
        approvalTools:
          choice === 'ask'
            ? [...new Set([...asksFirst, type])]
            : asksFirst.filter((tool) => tool !== type),
      });
    // Permissions apply at once. A pinned agent keeps its older rules, so it gets the permission
    // only when those rules already ask, or do not ask, as was chosen.
    const active = agent.draftHold || !agent.pinnedConfigurationId;
    const applies =
      choice === 'off' ||
      active ||
      agent.approvalSettings.approvalTools.includes(type) === (choice === 'ask');
    if (applies) await applyToolGrants(tx, actor, agentId, { [type]: choice !== 'off' });
    return {
      message: 'Changes saved.',
      notice: applies
        ? undefined
        : `${rewrites ? 'Saved in a new version. This' : 'This'} agent runs an older version, so nothing changes until you switch.`,
    };
  });
}
