import 'server-only';

import { z } from 'zod';

import { budgetsSchema } from '@/lib/budgets';
import { validateKnowledgeUpload } from '@/lib/knowledge/extract';
import { maxKnowledgeBytes, maxKnowledgeUploadLabel } from '@/lib/knowledge/types';
import { lifecycleStates } from '@/lib/lifecycle';
import type { AgentMcpSelection } from '@/lib/mcp-allowlist';
import { listAgentMcpSelections } from '@/lib/server/ability-queries';
import { createAgentFromTemplate } from '@/lib/server/agents-mutations';
import { persistGlobalPause } from '@/lib/server/controls-mutations';
import { removeDoNotContact } from '@/lib/server/do-not-contact';
import { deleteKnowledgeDocument, uploadKnowledgeDocument } from '@/lib/server/knowledge-mutations';
import { persistBudgets, persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { persistAgentMcpConnections } from '@/lib/server/mcp-mutations';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { existingAgent } from '@/lib/server/operations/read';
import {
  defineOperation,
  OperationFailure,
  settle,
  timestamp,
} from '@/lib/server/operations/registry';
import {
  deleteSkill,
  persistAgentSkills,
  persistSkill,
  skillInput,
} from '@/lib/server/skills-mutations';
import { listAgentSkillIds, listSkills } from '@/lib/server/skills-queries';
import { getTemplates } from '@/lib/server/workspace-queries';

const agentId = z.uuid().describe('Agent ID from list_agents.');
const skillId = z.uuid().describe('Skill ID from list_skills.');
const connectionId = z.uuid().describe('Connection ID from list_mcp_connections.');
const confirm =
  'Before calling, state exactly what will change and get the administrator’s explicit confirmation in this conversation.';
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const message = z.object({ message: z.string() });

const skillSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  title: z.string(),
  description: z.string(),
  version: z.number().int(),
  updatedAt: timestamp,
  agentCount: z.number().int(),
});

async function findSkill(id: string) {
  const skill = (await listSkills()).items.find((item) => item.id === id);
  if (!skill) throw new OperationFailure('Skill not found.', 'not_found');
  return skill;
}

// The change runs inside the service's locked transaction, so parallel
// attach and detach calls for one agent each keep the other's change.
async function replaceSkills(actor: string, id: string, next: (current: string[]) => string[]) {
  settle(await persistAgentSkills(actor, id, next));
  return { skillIds: await listAgentSkillIds(id) };
}

/** The endpoint without its query string, which may carry a key. */
function endpoint(url: string) {
  const parsed = new URL(url);
  return parsed.origin + parsed.pathname;
}

async function replaceMcpSelections(
  actor: string,
  id: string,
  next: (current: AgentMcpSelection[]) => AgentMcpSelection[],
) {
  settle(await persistAgentMcpConnections(actor, id, next));
  return { connections: await listAgentMcpSelections(id) };
}

const mcpAttachments = z.object({
  connections: z.array(z.object({ connectionId: z.uuid(), toolNames: z.array(z.string()) })),
});

export const adminOperations = [
  defineOperation({
    name: 'set_agent_lifecycle',
    title: 'Switch an agent between shadow and live',
    description: `Switch an agent to live, back to shadow, or restart a stopped or paused agent in shadow. Live means policy-approved actions are sent to real people; only switch an agent live when the administrator explicitly asked for it in this conversation. Going live is allowed only from shadow. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'PUT', path: '/agents/{agentId}/lifecycle' },
    input: z.object({ agentId, lifecycle: z.enum(['shadow', 'live']) }),
    output: message,
    async handler({ agentId: id, lifecycle }, { actor }) {
      return settle(
        await persistLifecycle(
          actor,
          id,
          lifecycle,
          lifecycle === 'live' ? ['shadow'] : ['live', 'paused', 'stopped'],
        ),
      );
    },
  }),
  defineOperation({
    name: 'set_global_outbound_pause',
    title: 'Turn the global outbound pause on or off',
    description: `Turn the workspace-wide outbound pause on or off. While it is on, no agent sends anything externally. Turning it off lets every live agent send again; only do that when the administrator explicitly asked for it in this conversation. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'PUT', path: '/outbound-pause' },
    input: z.object({ paused: z.boolean() }),
    output: z.object({ paused: z.boolean() }),
    async handler({ paused }, { actor }) {
      await persistGlobalPause(actor, paused);
      return { paused };
    },
  }),
  defineOperation({
    name: 'set_agent_budgets',
    title: 'Change an agent’s budgets',
    description: `Change an agent’s spend caps, request and outbound-action quotas, concurrency and run limits. Fields you leave out keep their current values; a null spend cap means no cap. Show the current and new values first (get_agent lists the budgets). ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'PATCH', path: '/agents/{agentId}/budgets' },
    input: z.object({
      agentId,
      budgets: budgetsSchema
        .partial()
        .refine((value) => Object.keys(value).length > 0, 'Change at least one budget.')
        .describe('Spend caps are in USD cents.'),
    }),
    output: z.object({ budgets: z.record(z.string(), z.number().nullable()), message: z.string() }),
    async handler({ agentId: id, budgets }, { actor }) {
      const saved = settle(
        await persistBudgets(actor, id, (current) => ({ ...current, ...budgets })),
      );
      return { budgets: saved.budgets, message: saved.message };
    },
  }),
  defineOperation({
    name: 'list_skills',
    title: 'List library skills',
    description:
      'Skills in the shared skill library, without their bodies. Pass agentId to see which are attached to that agent. Read one with get_skill.',
    scope: 'admin',
    annotations: read,
    http: { method: 'GET', path: '/skills' },
    input: z.object({ agentId: agentId.optional() }),
    output: z.object({
      skills: z.array(
        skillSummary.extend({
          attached: z.boolean().nullable().describe('Null unless agentId was given.'),
        }),
      ),
    }),
    async handler({ agentId: id }) {
      const [{ items }, attached] = await Promise.all([
        listSkills(),
        id ? existingAgent(id).then(async () => new Set(await listAgentSkillIds(id))) : null,
      ]);
      return {
        skills: items.map((item) => ({
          id: item.id,
          name: item.name,
          title: item.title,
          description: item.description,
          version: item.version,
          updatedAt: item.updatedAt,
          agentCount: item.agentCount,
          attached: attached ? attached.has(item.id) : null,
        })),
      };
    },
  }),
  defineOperation({
    name: 'get_skill',
    title: 'Get a library skill',
    description: 'One library skill with its Markdown body.',
    scope: 'admin',
    annotations: read,
    http: { method: 'GET', path: '/skills/{skillId}' },
    input: z.object({ skillId }),
    output: skillSummary.extend({ body: z.string(), savedBy: z.string(), createdAt: timestamp }),
    async handler({ skillId: id }) {
      const skill = await findSkill(id);
      return {
        id: skill.id,
        name: skill.name,
        title: skill.title,
        description: skill.description,
        version: skill.version,
        updatedAt: skill.updatedAt,
        agentCount: skill.agentCount,
        body: skill.body,
        savedBy: skill.actor,
        createdAt: skill.createdAt,
      };
    },
  }),
  defineOperation({
    name: 'create_skill',
    title: 'Create a library skill',
    description: `Add a skill to the shared library. Agents load it only once it is attached to them with attach_skill. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/skills' },
    input: skillInput,
    output: z.object({ id: z.uuid(), version: z.number().int() }),
    async handler(input, { actor }) {
      return settle(await persistSkill(actor, input));
    },
  }),
  defineOperation({
    name: 'update_skill',
    title: 'Update a library skill',
    description: `Change a library skill’s name, title, description or Markdown body. Fields you leave out stay as they are. Every agent the skill is attached to uses the new text from its next run. Show the change first. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'PATCH', path: '/skills/{skillId}' },
    input: skillInput
      .partial()
      .extend({ skillId })
      .refine((value) => Object.keys(value).length > 1, 'Change at least one field.'),
    output: z.object({ id: z.uuid(), version: z.number().int() }),
    async handler({ skillId: id, ...changes }, { actor }) {
      const current = await findSkill(id);
      return settle(
        await persistSkill(
          actor,
          {
            name: changes.name ?? current.name,
            title: changes.title ?? current.title,
            description: changes.description ?? current.description,
            body: changes.body ?? current.body,
          },
          id,
        ),
      );
    },
  }),
  defineOperation({
    name: 'delete_skill',
    title: 'Delete a library skill',
    description: `Delete a skill from the library and detach it from every agent. This cannot be undone. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/skills/{skillId}' },
    input: z.object({ skillId }),
    output: z.object({ deleted: z.literal(true) }),
    async handler({ skillId: id }, { actor }) {
      if (!(await deleteSkill(actor, id)))
        throw new OperationFailure('Skill not found.', 'not_found');
      return { deleted: true as const };
    },
  }),
  defineOperation({
    name: 'attach_skill',
    title: 'Attach a skill to an agent',
    description: `Attach a library skill to an agent so it can load it. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'PUT', path: '/agents/{agentId}/skills/{skillId}' },
    input: z.object({ agentId, skillId }),
    output: z.object({ skillIds: z.array(z.uuid()) }),
    handler: ({ agentId: id, skillId: skill }, { actor }) =>
      replaceSkills(actor, id, (current) => [...current, skill]),
  }),
  defineOperation({
    name: 'detach_skill',
    title: 'Detach a skill from an agent',
    description: `Detach a skill from an agent. The skill stays in the library. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/agents/{agentId}/skills/{skillId}' },
    input: z.object({ agentId, skillId }),
    output: z.object({ skillIds: z.array(z.uuid()) }),
    handler: ({ agentId: id, skillId: skill }, { actor }) =>
      replaceSkills(actor, id, (current) => current.filter((item) => item !== skill)),
  }),
  defineOperation({
    name: 'list_mcp_connections',
    title: 'List MCP connections',
    description:
      'Remote MCP servers in the connection library with the tools the administrator allowed and whether each is read-only. Headers and credentials are never returned. Pass agentId to see the tools granted to that agent. Creating or editing connections, including their headers, stays in Orbit’s browser interface.',
    scope: 'admin',
    annotations: read,
    http: { method: 'GET', path: '/mcp-connections' },
    input: z.object({ agentId: agentId.optional() }),
    output: z.object({
      connections: z.array(
        z.object({
          id: z.uuid(),
          name: z.string(),
          endpoint: z.string().describe('URL without its query string.'),
          transport: z.string(),
          tools: z.array(z.object({ name: z.string(), readOnly: z.boolean() })).nullable(),
          hasHeaders: z.boolean(),
          updatedAt: timestamp,
          agentCount: z.number().int(),
          grantedTools: z
            .array(z.string())
            .nullable()
            .describe('Tools granted to agentId; null when not attached or no agentId.'),
        }),
      ),
    }),
    async handler({ agentId: id }) {
      const [{ items }, granted] = await Promise.all([
        listMcpConnections(),
        id
          ? existingAgent(id).then(
              async () =>
                new Map(
                  (await listAgentMcpSelections(id)).map((row) => [
                    row.connectionId,
                    row.toolNames,
                  ]),
                ),
            )
          : null,
      ]);
      return {
        connections: items.map((item) => ({
          id: item.id,
          name: item.name,
          endpoint: endpoint(item.url),
          transport: item.transport,
          tools: item.toolAllowlist,
          hasHeaders: item.hasHeaders,
          updatedAt: item.updatedAt,
          agentCount: item.agentCount,
          grantedTools: granted?.get(item.id) ?? null,
        })),
      };
    },
  }),
  defineOperation({
    name: 'attach_mcp_connection',
    title: 'Grant an agent tools from an MCP connection',
    description: `Attach an existing MCP connection to an agent and grant it the listed tools, replacing any earlier grant for that connection. Only tools the administrator marked read-only can be granted. This tool cannot create connections or set headers or credentials; that stays in Orbit’s browser interface. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    http: { method: 'PUT', path: '/agents/{agentId}/mcp-connections/{connectionId}' },
    input: z.object({
      agentId,
      connectionId,
      toolNames: z.array(z.string().trim().min(1).max(120)).min(1).max(200),
    }),
    output: mcpAttachments,
    handler: ({ agentId: id, connectionId: connection, toolNames }, { actor }) =>
      replaceMcpSelections(actor, id, (current) => [
        ...current.filter((row) => row.connectionId !== connection),
        { connectionId: connection, toolNames },
      ]),
  }),
  defineOperation({
    name: 'detach_mcp_connection',
    title: 'Detach an MCP connection from an agent',
    description: `Remove an MCP connection and all its tool grants from an agent. The connection stays in the library. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/agents/{agentId}/mcp-connections/{connectionId}' },
    input: z.object({ agentId, connectionId }),
    output: mcpAttachments,
    handler: ({ agentId: id, connectionId: connection }, { actor }) =>
      replaceMcpSelections(actor, id, (current) =>
        current.filter((row) => row.connectionId !== connection),
      ),
  }),
  defineOperation({
    name: 'upload_knowledge_document',
    title: 'Add a text document to an agent’s knowledge',
    description: `Add a Markdown, plain text or FAQ document to an agent’s private knowledge library. It is indexed in the background; follow it with list_knowledge_documents. PDFs are uploaded in Orbit’s browser interface. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents/{agentId}/knowledge' },
    input: z.object({
      agentId,
      filename: z
        .string()
        .trim()
        .max(160)
        .regex(
          /^[A-Za-z0-9][A-Za-z0-9 _.-]*\.(md|markdown|txt|faq)$/i,
          'Use a plain file name ending in .md, .markdown, .txt or .faq.',
        ),
      content: z
        .string()
        .min(1)
        .refine(
          (value) => Buffer.byteLength(value) <= maxKnowledgeBytes,
          `Keep the document under ${maxKnowledgeUploadLabel}.`,
        )
        .describe(`UTF-8 document text, at most ${maxKnowledgeUploadLabel}.`),
    }),
    output: z.object({ documentId: z.uuid(), message: z.string() }),
    async handler({ agentId: id, filename, content }, { actor }) {
      const bytes = new TextEncoder().encode(content);
      const file = { name: filename, type: '', size: bytes.byteLength, bytes };
      const validated = validateKnowledgeUpload(file);
      if ('error' in validated || validated.kind === 'pdf')
        throw new OperationFailure('Upload a Markdown, plain text or FAQ document.');
      const result = settle(await uploadKnowledgeDocument(actor, { kind: 'agent', id }, file));
      if (!result.documentId) throw new OperationFailure(result.message);
      return { documentId: result.documentId, message: result.message };
    },
  }),
  defineOperation({
    name: 'delete_knowledge_document',
    title: 'Delete a knowledge document',
    description: `Delete a document and its indexed passages from an agent’s private knowledge library. This cannot be undone. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/agents/{agentId}/knowledge/{documentId}' },
    input: z.object({
      agentId,
      documentId: z.uuid().describe('Document ID from list_knowledge_documents.'),
    }),
    output: message,
    async handler({ agentId: id, documentId }, { actor }) {
      return settle(await deleteKnowledgeDocument(actor, { kind: 'agent', id }, documentId));
    },
  }),
  defineOperation({
    name: 'list_templates',
    title: 'List agent templates',
    description: 'Starting configurations for new agents. Use a template ID with create_agent.',
    scope: 'admin',
    annotations: read,
    http: { method: 'GET', path: '/templates' },
    input: z.object({}),
    output: z.object({
      templates: z.array(
        z.object({
          id: z.string(),
          title: z.string(),
          revision: z.number().int(),
          role: z.string(),
          mission: z.string(),
        }),
      ),
    }),
    async handler() {
      const { items } = await getTemplates();
      return {
        templates: items.map((item) => ({
          id: item.id,
          title: item.title,
          revision: item.revision,
          role: item.config.role,
          mission: item.config.mission,
        })),
      };
    },
  }),
  defineOperation({
    name: 'create_agent',
    title: 'Create an agent from a template',
    description: `Create a new agent from a template. It starts in shadow mode: it does real reads and model calls but sends nothing externally until an administrator switches it live. Credentials such as its OpenRouter key are added in Orbit’s browser interface. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/agents' },
    input: z.object({
      templateId: z.string().trim().min(1).max(80).describe('Template ID from list_templates.'),
      name: z.string().trim().min(1).max(80),
      mission: z.string().trim().min(1).max(2000),
    }),
    output: z.object({ agentId: z.uuid(), lifecycle: z.enum(lifecycleStates) }),
    async handler({ templateId, name, mission }, { actor }) {
      const created = await createAgentFromTemplate(actor, templateId, { name, mission });
      if (!created.ok) throw new OperationFailure('Template not found.', 'not_found');
      return { agentId: created.agentId, lifecycle: 'shadow' as const };
    },
  }),
  defineOperation({
    name: 'remove_do_not_contact',
    title: 'Let agents contact someone again',
    description: `Remove one entry from the workspace’s do-not-contact list. An entry with source opt-out means the person asked agents to stop: remove it only when they asked to hear from you again or the entry is wrong. ${confirm}`,
    scope: 'admin',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    http: { method: 'DELETE', path: '/do-not-contact/{recipient}' },
    input: z.object({
      recipient: z.string().min(1).max(320).describe('recipient from list_do_not_contact.'),
    }),
    output: message,
    async handler({ recipient }, { actor }) {
      if (!(await removeDoNotContact(actor, recipient)))
        throw new OperationFailure('Entry not found.', 'not_found');
      return { message: `Removed ${recipient} from the do-not-contact list.` };
    },
  }),
];
