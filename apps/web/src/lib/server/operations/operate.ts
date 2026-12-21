import 'server-only';

import { z } from 'zod';

import { requireScope } from '@/lib/auth';
import { currentPrincipal, scopeIncludes } from '@/lib/principal';
import { chatConfigChanges } from '@/lib/runtime/chat-config-proposal';
import { enqueueSimulation } from '@/lib/runtime/run-admission';
import { addDoNotContact } from '@/lib/server/do-not-contact';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { defineOperation, OperationFailure, settle } from '@/lib/server/operations/registry';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { versionSummaries } from '@/lib/server/version-refs';
import {
  previewConfigurationChange,
  saveConfigurationChange,
  spendFields,
} from '@/lib/server/workspace-mutations';

const agentId = z.uuid().describe('Agent ID from list_agents.');
const confirm =
  'Before calling, describe exactly what will happen and get the administrator’s explicit confirmation in this conversation.';

const message = z.object({ message: z.string() });
const configDiff = z.array(
  z.object({ label: z.string(), field: z.string(), before: z.string(), after: z.string() }),
);

const changes = chatConfigChanges.describe(
  'Fields to change, each with its complete replacement value: name, mission, role, personality, instructions, engagementCriteria, mainModel, evaluatorModel, xDiscoveryPaused, xDiscoveryMaxPostsPerPoll, xSearchQuerySettings, xDiscoveryFilters. Changing xDiscoveryPaused, xDiscoveryMaxPostsPerPoll, xSearchQuerySettings or xDiscoveryFilters needs the admin scope.',
);

async function requireSpendScope(fields: { field: string }[]) {
  if (fields.some(({ field }) => spendFields.has(field))) await requireScope('admin');
}

export const operateOperations = [
  defineOperation({
    name: 'decide_approval',
    title: 'Approve or reject a proposed action',
    description: `Approve or reject one pending proposed action from list_pending_approvals. Approval re-runs every policy check and may queue a real external send when the agent is live and the global outbound pause is off. ${confirm} Show the draft you are approving. X DM replies and drafts moved to X Reply Review must be decided in the browser.`,
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/approvals/{intentId}/decision' },
    output: message,
    input: z.object({
      agentId,
      intentId: z.uuid().describe('intentId from list_pending_approvals.'),
      decision: z.enum(['approved', 'rejected']),
      draft: z
        .string()
        .trim()
        .min(1)
        .max(8000)
        .optional()
        .describe('Edited draft to send instead of the proposed one. Approval only.'),
      note: z.string().trim().max(1000).optional().describe('Review note kept with the decision.'),
    }),
    async handler(input, { actor }) {
      if (input.draft !== undefined && input.decision !== 'approved')
        throw new OperationFailure('Only an approval can edit the draft.');
      return settle(
        await reviewProposedAction(actor, input.agentId, input.intentId, input.decision, {
          editedPayload: input.draft === undefined ? undefined : { draft: input.draft },
          note: input.note ?? null,
        }),
      );
    },
  }),
  defineOperation({
    name: 'pause_agent',
    title: 'Pause an agent',
    description: `Pause a shadow or live agent. It stops accepting new work and pending jobs are cancelled; running work finishes or expires. ${confirm}`,
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'POST', path: '/agents/{agentId}/pause' },
    output: message,
    input: z.object({ agentId }),
    async handler({ agentId: id }, { actor }) {
      return settle(await persistLifecycle(actor, id, 'paused', ['shadow', 'live']));
    },
  }),
  defineOperation({
    name: 'resume_agent',
    title: 'Resume a paused agent in shadow mode',
    description: `Resume a paused agent in shadow mode, where it does real reads and model calls but every external write is suppressed and logged. Switching to live, or restarting a stopped agent, needs the administrator. ${confirm}`,
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'POST', path: '/agents/{agentId}/resume' },
    output: message,
    input: z.object({ agentId }),
    async handler({ agentId: id }, { actor }) {
      return settle(await persistLifecycle(actor, id, 'shadow', ['paused']));
    },
  }),
  defineOperation({
    name: 'start_playground_run',
    title: 'Start a playground simulation',
    description:
      'Queue a playground simulation: the agent evaluates the input with mocked tools and never writes externally. It uses model budget. Returns a runId; follow it with get_run. Defaults to the latest configuration version.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/playground-runs' },
    output: z.object({ runId: z.uuid(), version: z.number().int(), message: z.string() }),
    input: z.object({
      agentId,
      input: z.string().trim().min(1).max(16000).describe('A post, message or question to test.'),
      version: z.number().int().positive().optional().describe('Configuration version to test.'),
    }),
    async handler({ agentId: id, input, version }, { actor }) {
      const versions = await versionSummaries(id);
      const chosen =
        version === undefined ? versions.at(0) : versions.find((row) => row.version === version);
      if (!chosen) throw new OperationFailure('Configuration version not found.', 'not_found');
      const queued = await enqueueSimulation({
        actor,
        agentId: id,
        configurationId: chosen.id,
        input,
      });
      if ('error' in queued || !queued.runId)
        throw new OperationFailure(
          ('notice' in queued && queued.notice) ||
            ('error' in queued && queued.error) ||
            'The simulation could not be queued.',
        );
      return { runId: queued.runId, version: chosen.version, message: queued.message };
    },
  }),
  defineOperation({
    name: 'preview_configuration_change',
    title: 'Preview a configuration change',
    description:
      'Show the field-by-field diff a configuration change would make to the latest version, and any model problem. Saves nothing. When the latest version is not the one running (an unactivated draft or a pin), `baseNotRunning` lists the changes the save would also carry forward; show those too. Always show the diff to the administrator before save_configuration_change.',
    scope: 'operate',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    http: { method: 'POST', path: '/agents/{agentId}/configuration/preview' },
    output: z.object({
      baseVersion: z.number().int(),
      diff: configDiff,
      modelError: z.string().nullable(),
      baseNotRunning: z
        .object({
          runningVersion: z.number().int(),
          reason: z.string(),
          changes: z.array(z.object({ field: z.string(), before: z.string(), after: z.string() })),
        })
        .nullable(),
    }),
    input: z.object({ agentId, changes }),
    async handler({ agentId: id, changes: fields }) {
      await requireSpendScope(fields);
      return settle(await previewConfigurationChange(id, fields));
    },
  }),
  defineOperation({
    name: 'save_configuration_change',
    title: 'Save a configuration change as a new version',
    description: `Save a configuration change as the next version. Earlier versions are kept. Call preview_configuration_change first, show its diff, and pass its baseVersion; the save is refused if the configuration changed since. With an operate credential the new version is a draft: the agent keeps running its current version until the administrator activates the draft in the agent's Versions panel. Admin credentials activate it at once unless the agent is pinned. ${confirm}`,
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/configuration/versions' },
    output: z.object({
      version: z.number().int(),
      diff: configDiff,
      active: z.boolean().describe('False when the new version is a draft waiting for activation.'),
    }),
    input: z.object({
      agentId,
      baseVersion: z.number().int().positive().describe('baseVersion from the preview.'),
      changes,
    }),
    async handler({ agentId: id, baseVersion, changes: fields }, { actor }) {
      await requireSpendScope(fields);
      return settle(
        await saveConfigurationChange(actor, id, baseVersion, fields, {
          activate: scopeIncludes(currentPrincipal()?.scope ?? 'operate', 'admin'),
        }),
      );
    },
  }),
  defineOperation({
    name: 'add_do_not_contact',
    title: 'Stop every agent contacting someone',
    description: `Add one person to the workspace’s do-not-contact list. No agent can email, message or reply to them until an administrator removes the entry. ${confirm}`,
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'POST', path: '/do-not-contact' },
    input: z.object({
      contact: z
        .string()
        .trim()
        .min(1)
        .max(320)
        .describe('An email address, an X @handle or a Reddit u/name.'),
      reason: z.string().trim().min(1).max(500),
    }),
    output: z.object({ recipient: z.string() }),
    async handler(input, { actor }) {
      return settle(await addDoNotContact(actor, input));
    },
  }),
];
