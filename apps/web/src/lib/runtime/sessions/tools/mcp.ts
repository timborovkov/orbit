import type { MCPClient } from '@ai-sdk/mcp';
import { asSchema, type Tool } from 'ai';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { mcpToolId, mcpToolIsReadOnly, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import {
  connectMcpClient,
  listRemoteTools,
  type McpConnectionConfig,
  mcpDiscoverySignal,
  mcpToolAlias,
  mcpToolFingerprint,
  pinMcpTools,
} from '@/lib/runtime/mcp';
import { inEvaluation, sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';
import { reportFailure } from '@/lib/runtime/telemetry';
import { hashContract } from '@/lib/runtime/treg/catalog';
import { agentMcpConnections, mcpConnections } from '@/lib/schema';

const DISCOVERY_MS = 10_000;
const CALL_MS = 60_000;
const FRESH_MS = 10 * 60_000;
/** How long a broken server is left alone, so that it does not delay every turn. */
const BROKEN_MS = 60_000;

interface Definition {
  name: string;
  description: string;
  input: z.ZodType<Record<string, unknown>>;
}

const known = new Map<string, { until: number; definitions: Definition[] }>();

async function loadConnections(agentId: string): Promise<McpConnectionConfig[]> {
  return await db()
    .select({
      id: mcpConnections.id,
      name: mcpConnections.name,
      url: mcpConnections.url,
      transport: mcpConnections.transport,
      encryptedHeaders: mcpConnections.encryptedHeaders,
      toolAllowlist: mcpConnections.toolAllowlist,
      grantedTools: agentMcpConnections.toolNames,
    })
    .from(agentMcpConnections)
    .innerJoin(mcpConnections, eq(agentMcpConnections.connectionId, mcpConnections.id))
    .where(eq(agentMcpConnections.agentId, agentId));
}

function inputOf(schema: unknown): Pick<Definition, 'input'> & { note?: string } {
  try {
    const input = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    // The model is shown the schema converted back, so it has to survive the round trip.
    if (z.toJSONSchema(input, { io: 'input' }).type === 'object')
      return { input: input as Definition['input'] };
  } catch {
    // A schema Zod cannot express. The server still validates its own input.
  }
  return {
    input: z.record(z.string(), z.unknown()),
    note: `\nInput schema: ${JSON.stringify(schema)}`,
  };
}

/** The server's tools that an administrator allowed and that did not change since. */
async function approvedTools(
  connection: McpConnectionConfig,
  client: MCPClient,
  signal: AbortSignal,
) {
  const allowlist = normalizeMcpAllowlist(connection.toolAllowlist);
  const pins = new Map(allowlist?.map((tool) => [tool.name, tool.fingerprint]));
  const approved = new Map<string, Tool>();
  const unpinned: Record<string, string> = {};
  const listed = Object.entries(await listRemoteTools(client, signal));
  const found = await Promise.all(
    listed
      .filter(([name]) => pins.has(name))
      .map(async ([name, tool]) => ({ name, tool, fingerprint: await mcpToolFingerprint(tool) })),
  );
  for (const { name, tool, fingerprint } of found) {
    const pinned = pins.get(name);
    if (pinned && pinned !== fingerprint) continue;
    if (!pinned) unpinned[name] = fingerprint;
    approved.set(name, tool);
  }
  if (Object.keys(unpinned).length) await pinMcpTools(connection, unpinned);
  return approved;
}

/** One connection for one turn. It opens for the first call, or to learn what the tools are. */
function lazyServer(connection: McpConnectionConfig, turn: AbortSignal) {
  const clients: MCPClient[] = [];
  let opening: Promise<Map<string, Tool>> | undefined;
  const open = async () => {
    const signal = mcpDiscoverySignal(turn, DISCOVERY_MS);
    const client = await connectMcpClient(connection, signal);
    clients.push(client);
    return await approvedTools(connection, client, signal);
  };
  return {
    tools: () => {
      opening ??= open().catch((error: unknown) => {
        // The next call may try again.
        opening = undefined;
        throw error;
      });
      return opening;
    },
    close: async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}

type Server = ReturnType<typeof lazyServer>;

async function definitionsOf(agentId: string, connection: McpConnectionConfig, server: Server) {
  const { grantedTools: _grants, ...endpoint } = connection;
  const key = hashContract(endpoint);
  const now = Date.now();
  for (const [stale, { until }] of known) if (until <= now) known.delete(stale);
  const saved = known.get(key);
  if (saved) return saved.definitions;
  let definitions: Definition[] = [];
  try {
    for (const [name, tool] of await server.tools()) {
      const { input, note = '' } = inputOf(await asSchema(tool.inputSchema).jsonSchema);
      const description = typeof tool.description === 'string' ? tool.description : name;
      definitions.push({ name, input, description: description + note });
    }
    known.set(key, { until: now + FRESH_MS, definitions });
  } catch (error) {
    reportFailure('worker.runtime', { agentId }, error);
    definitions = [];
    known.set(key, { until: now + BROKEN_MS, definitions });
  }
  return definitions;
}

/** Keep the text. Pictures and audio would only fill the context with encoded bytes. */
function readable(output: unknown) {
  if (!output || typeof output !== 'object' || !('content' in output)) return output;
  const { content } = output;
  if (!Array.isArray(content)) return output;
  return {
    ...output,
    content: content.map((part: unknown) =>
      part && typeof part === 'object' && 'data' in part
        ? { ...part, data: 'Left out: not text.' }
        : part,
    ),
  };
}

export const mcpTools: ToolSource = async ({ agent, session, signal }) => {
  // A saved case replays without outside systems.
  if (inEvaluation(session)) return [];
  const granted = (await loadConnections(agent.id)).flatMap((connection) => {
    const allowlist = normalizeMcpAllowlist(connection.toolAllowlist);
    const names = connection.grantedTools.filter((name) => mcpToolIsReadOnly(allowlist, name));
    return names.length ? [{ connection, names, server: lazyServer(connection, signal) }] : [];
  });
  const tools = await Promise.all(
    granted.map(async ({ connection, names, server }) =>
      (await definitionsOf(agent.id, connection, server))
        .filter(({ name }) => names.includes(name))
        .map(({ name, description, input }) =>
          sessionTool({
            name: mcpToolAlias(connection.name, name),
            description: `From the outside service "${connection.name}". ${description}`,
            effect: 'read',
            input,
            action: (args) => ({
              type: mcpToolId(connection.name, name),
              mcp: {
                connectionId: connection.id,
                name,
                url: connection.url,
                transport: connection.transport,
              },
              payload: args,
            }),
            execute: async (args, run) => {
              try {
                const tool = (await server.tools()).get(name);
                if (!tool?.execute)
                  return { result: { error: 'The service changed this tool or withdrew it.' } };
                const output: unknown = await tool.execute(args, {
                  toolCallId: run.key,
                  messages: [],
                  abortSignal: AbortSignal.any([run.signal, AbortSignal.timeout(CALL_MS)]),
                  context: {},
                });
                const failed =
                  output && typeof output === 'object' && 'isError' in output && output.isError;
                return {
                  result: {
                    ...(failed ? { error: 'The service reported an error.' } : {}),
                    untrustedResult: readable(output),
                  },
                };
              } catch {
                run.signal.throwIfAborted();
                // The error can name the endpoint, which stays out of the context.
                return { result: { error: `The service "${connection.name}" did not answer.` } };
              }
            },
          }),
        ),
    ),
  );
  return {
    tools: tools.flat(),
    close: async () => {
      await Promise.allSettled(granted.map(({ server }) => server.close()));
    },
  };
};
