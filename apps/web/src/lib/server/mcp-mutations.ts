import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import {
  type AgentMcpSelection,
  type McpAllowedTool,
  mcpFingerprint,
  mcpToolIsReadOnly,
  normalizeMcpAllowlist,
} from '@/lib/mcp-allowlist';
import { requirePrincipalScope } from '@/lib/principal';
import { mcpEndpointHeaderError, mcpHeadersFromRows, sameMcpEndpoint } from '@/lib/runtime/mcp';
import { encryptSecret } from '@/lib/runtime/secrets';
import {
  agentMcpConnections,
  agents,
  audit,
  mcpConnections,
  type McpTransport,
} from '@/lib/schema';
import { skillSlug } from '@/lib/server/skills-mutations';

const toolName = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/, 'Use a valid tool name.');

const allowEntry = z.union([
  toolName.transform((name): McpAllowedTool => ({ name, readOnly: false })),
  z.object({
    name: toolName,
    readOnly: z.boolean(),
    fingerprint: z.string().regex(mcpFingerprint).optional(),
  }),
]);

export const mcpHeaderRow = z.object({
  key: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/, 'Use a valid header name.'),
  value: z.string().max(2000),
});

export const mcpEndpointInput = z.object({
  url: z
    .string()
    .max(2000)
    .pipe(z.url({ protocol: /^https?$/, normalize: true }))
    .refine((url) => {
      const parsed = new URL(url);
      return !parsed.username && !parsed.password && !parsed.hash;
    }),
  transport: z.enum(['http', 'sse']),
});

export const mcpSelectionInput = z.object({
  connectionId: z.uuid(),
  revision: z.iso.datetime(),
  toolNames: z.array(toolName).max(200),
});

export const mcpConnectionInput = z.object({
  name: skillSlug,
  ...mcpEndpointInput.shape,
  toolAllowlist: z
    .array(allowEntry)
    .max(200)
    .transform((tools) => normalizeMcpAllowlist(tools)),
  headers: z.array(mcpHeaderRow).max(40),
});

export type McpConnectionInput = z.infer<typeof mcpConnectionInput>;

/** Record who vouched for a tool: read-only tools run without anyone approving each call. */
async function auditToolTrust(
  tx: Tx,
  actor: string,
  connection: string,
  before: McpAllowedTool[] | null,
  after: McpAllowedTool[] | null,
) {
  const previous = new Map(before?.map((tool) => [tool.name, tool]));
  const readOnly = (after ?? []).filter((tool) => tool.readOnly);
  const marked = readOnly.filter(({ name }) => !previous.get(name)?.readOnly);
  const accepted = readOnly.filter(({ name, fingerprint }) => {
    const old = previous.get(name);
    return old?.readOnly && old.fingerprint && fingerprint && old.fingerprint !== fingerprint;
  });
  const names = (tools: McpAllowedTool[]) => tools.map(({ name }) => name).join(', ');
  const entries = [
    ...(marked.length
      ? [`Marked MCP tools on ${connection} as having no side effects: ${names(marked)}`]
      : []),
    ...(accepted.length ? [`Accepted changed MCP tools on ${connection}: ${names(accepted)}`] : []),
  ];
  if (entries.length) await tx.insert(audit).values(entries.map((action) => ({ actor, action })));
}

export async function persistMcpConnection(
  actor: string,
  input: McpConnectionInput,
  connectionId?: string,
  clearHeaders = false,
) {
  requirePrincipalScope('admin');
  return await db().transaction(async (tx) => {
    const headers = clearHeaders ? undefined : mcpHeadersFromRows(input.headers);
    if (connectionId) {
      const current = (
        await tx
          .select()
          .from(mcpConnections)
          .where(eq(mcpConnections.id, connectionId))
          .for('update')
      ).at(0);
      if (!current) return { error: 'Connection not found.' as const };
      const endpointChanged = !sameMcpEndpoint(current, input);
      if (endpointChanged && current.encryptedHeaders && !clearHeaders && !headers) {
        return { error: mcpEndpointHeaderError };
      }
      const currentTools = normalizeMcpAllowlist(current.toolAllowlist);
      // A client that does not know about pins must not remove them by saving.
      const toolAllowlist = endpointChanged
        ? input.toolAllowlist
        : (input.toolAllowlist?.map((tool) => {
            const fingerprint =
              tool.fingerprint ?? currentTools?.find(({ name }) => name === tool.name)?.fingerprint;
            return fingerprint ? { ...tool, fingerprint } : tool;
          }) ?? null);
      let encryptedHeaders = current.encryptedHeaders;
      if (clearHeaders) encryptedHeaders = null;
      else if (headers) {
        try {
          encryptedHeaders = encryptSecret(connectionId, JSON.stringify(headers));
        } catch {
          return {
            error:
              'Set ORBIT_ENCRYPTION_KEY to a 64-character hex key before saving MCP headers.' as const,
          };
        }
      }
      try {
        await tx
          .update(mcpConnections)
          .set({
            name: input.name,
            url: input.url,
            transport: input.transport satisfies McpTransport,
            toolAllowlist,
            encryptedHeaders,
            actor,
            updatedAt: new Date(),
          })
          .where(eq(mcpConnections.id, connectionId));
      } catch {
        return { error: 'That connection name is already in use.' as const };
      }
      const retainedGrants = endpointChanged
        ? []
        : (input.toolAllowlist?.filter((tool) => tool.readOnly).map((tool) => sql`${tool.name}`) ??
          []);
      const retainedNames = sql`ARRAY[${sql.join(retainedGrants, sql`, `)}]::text[]`;
      // Remove grants when the endpoint changes or the tool loses its read-only classification.
      await tx
        .update(agentMcpConnections)
        .set({
          toolNames: sql`ARRAY(SELECT tool FROM unnest(${agentMcpConnections.toolNames}) AS granted(tool) WHERE tool = ANY(${retainedNames}))`,
        })
        .where(
          and(
            eq(agentMcpConnections.connectionId, connectionId),
            sql`NOT (${agentMcpConnections.toolNames} <@ ${retainedNames})`,
          ),
        );
      await tx.insert(audit).values({
        actor,
        action: `Updated MCP connection ${input.name}`,
      });
      await auditToolTrust(
        tx,
        actor,
        input.name,
        endpointChanged ? null : currentTools,
        toolAllowlist,
      );
      return { id: connectionId };
    }

    const id = randomUUID();
    let encryptedHeaders: string | null = null;
    if (headers) {
      try {
        encryptedHeaders = encryptSecret(id, JSON.stringify(headers));
      } catch {
        return {
          error:
            'Set ORBIT_ENCRYPTION_KEY to a 64-character hex key before saving MCP headers.' as const,
        };
      }
    }
    try {
      await tx.insert(mcpConnections).values({
        id,
        name: input.name,
        url: input.url,
        transport: input.transport satisfies McpTransport,
        toolAllowlist: input.toolAllowlist,
        encryptedHeaders,
        actor,
      });
    } catch {
      return { error: 'That connection name is already in use.' as const };
    }
    await tx.insert(audit).values({ actor, action: `Created MCP connection ${input.name}` });
    await auditToolTrust(tx, actor, input.name, null, input.toolAllowlist);
    return { id };
  });
}

export async function deleteMcpConnection(actor: string, connectionId: string) {
  requirePrincipalScope('admin');
  return await db().transaction(async (tx) => {
    const row = (
      await tx
        .delete(mcpConnections)
        .where(eq(mcpConnections.id, connectionId))
        .returning({ name: mcpConnections.name })
    ).at(0);
    if (!row) return false;
    await tx.insert(audit).values({ actor, action: `Deleted MCP connection ${row.name}` });
    return true;
  });
}

/**
 * Replaces an agent's MCP attachments and tool grants. The browser passes the
 * connection revisions it showed, and a changed connection is refused. An API
 * client passes a function to change the current grants instead: it runs with
 * the agent row locked, so concurrent attach and detach calls each keep the
 * other's change, and every granted tool is still checked as read-only.
 */
export async function persistAgentMcpConnections(
  actor: string,
  agentId: string,
  selections:
    | (AgentMcpSelection & { revision: string })[]
    | ((current: AgentMcpSelection[]) => (AgentMcpSelection & { revision?: string })[]),
) {
  requirePrincipalScope('admin');
  return await db().transaction(async (tx) => {
    // Serialize concurrent attachment replaces so two empty→insert saves cannot union.
    const agent = (
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for('update')
    ).at(0);
    if (!agent) return { error: 'Agent not found.' };
    const next: (AgentMcpSelection & { revision?: string })[] =
      typeof selections === 'function'
        ? selections(
            await tx
              .select({
                connectionId: agentMcpConnections.connectionId,
                toolNames: agentMcpConnections.toolNames,
              })
              .from(agentMcpConnections)
              .where(eq(agentMcpConnections.agentId, agentId)),
          )
        : selections;
    const unique = new Map(next.map((selection) => [selection.connectionId, selection]));
    if (unique.size) {
      const found = await tx
        .select({
          id: mcpConnections.id,
          allowlist: mcpConnections.toolAllowlist,
          updatedAt: mcpConnections.updatedAt,
        })
        .from(mcpConnections)
        .where(inArray(mcpConnections.id, [...unique.keys()]))
        .for('share');
      if (found.length !== unique.size)
        return { error: 'One or more MCP connections were not found.' };
      for (const connection of found) {
        const allowlist = normalizeMcpAllowlist(connection.allowlist);
        const selection = unique.get(connection.id);
        if (
          !selection ||
          (selection.revision !== undefined &&
            selection.revision !== connection.updatedAt.toISOString()) ||
          selection.toolNames.some((name) => !mcpToolIsReadOnly(allowlist, name))
        ) {
          return {
            error:
              'One or more MCP tools are no longer available as read-only. Refresh and try again.',
          };
        }
      }
    }
    await tx.delete(agentMcpConnections).where(eq(agentMcpConnections.agentId, agentId));
    if (unique.size) {
      await tx.insert(agentMcpConnections).values(
        [...unique.values()].map(({ connectionId, toolNames }) => ({
          agentId,
          connectionId,
          toolNames: [...new Set(toolNames)],
        })),
      );
    }
    await tx.insert(audit).values({
      actor,
      action: `Updated MCP attachments and tool grants for agent ${agentId} (${unique.size} connections)`,
    });
    return { count: unique.size };
  });
}
