'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import {
  listRemoteTools,
  mcpDiscoverySignal,
  mcpHostAllowed,
  mcpPrivateHostError,
  mcpToolFingerprint,
  openMcpClient,
} from '@/lib/runtime/mcp';
import {
  deleteMcpConnection,
  mcpConnectionInput,
  mcpEndpointInput,
  mcpHeaderRow,
  mcpSelectionInput,
  persistAgentMcpConnections,
  persistMcpConnection,
} from '@/lib/server/mcp-mutations';
import { resolveMcpDiscoverHeaders } from '@/lib/server/mcp-queries';

const uuid = z.uuid();

function parseJsonField<T>(raw: FormDataEntryValue | null, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function saveMcpConnection(
  form: FormData,
): Promise<{ error?: string; message?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = mcpConnectionInput.safeParse({
    name: form.get('name'),
    url: form.get('url'),
    transport: form.get('transport'),
    toolAllowlist: parseJsonField(form.get('toolAllowlist'), null),
    headers: parseJsonField(form.get('headers'), null),
  });
  if (!parsed.success) {
    return {
      error: 'Check the name, the address, the tools and the headers.',
    };
  }
  const connectionIdRaw = form.get('connectionId');
  const connectionId =
    typeof connectionIdRaw === 'string' && connectionIdRaw.trim() !== ''
      ? uuid.parse(connectionIdRaw)
      : undefined;
  const clearHeaders = form.get('clearHeaders') === 'true';
  const result = await persistMcpConnection(actor, parsed.data, connectionId, clearHeaders);
  if ('error' in result) return result;
  revalidatePath('/mcp');
  revalidatePath('/agents/[id]', 'page');
  revalidatePath('/');
  return { message: connectionId ? 'Connection saved.' : 'Connection created.' };
}

export async function removeMcpConnection(form: FormData): Promise<void> {
  await checkOrigin();
  const actor = await requireAdmin();
  const connectionId = uuid.parse(form.get('connectionId'));
  await deleteMcpConnection(actor, connectionId);
  revalidatePath('/mcp');
  revalidatePath('/agents/[id]', 'page');
  revalidatePath('/');
}

/** Attaches or detaches one connection, or changes which of its tools the agent has. */
export async function saveAgentMcpConnection(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = uuid.parse(form.get('agentId'));
  const selection = mcpSelectionInput.safeParse({
    connectionId: form.get('connectionId'),
    revision: form.get('revision'),
    toolNames: form.getAll('toolName'),
  });
  if (!selection.success) return { error: 'Check the selected tools.' };
  const { connectionId } = selection.data;
  const attached = form.get('enabled') !== 'false';
  const result = await persistAgentMcpConnections(actor, agentId, (current) => [
    ...current.filter((other) => other.connectionId !== connectionId),
    ...(attached ? [selection.data] : []),
  ]);
  if ('error' in result) return result;
  revalidatePath(`/agents/${agentId}`);
  return { message: 'Connected tools saved.' };
}

const discoverInput = z.object({
  ...mcpEndpointInput.shape,
  connectionId: uuid.optional(),
  clearHeaders: z.boolean().optional(),
  headers: z.array(mcpHeaderRow).max(40).optional(),
});

export interface McpDiscoveredTool {
  name: string;
  description: string;
  fingerprint: string;
}

/** Probe a remote MCP server for its tools using draft or stored credentials. */
export async function discoverMcpTools(input: {
  url: string;
  transport: 'http' | 'sse';
  connectionId?: string;
  clearHeaders?: boolean;
  headers?: { key: string; value: string }[];
}): Promise<{ tools: McpDiscoveredTool[] } | { error: string }> {
  await checkOrigin();
  await requireAdmin();
  const parsed = discoverInput.safeParse(input);
  if (!parsed.success) return { error: 'Provide a valid URL, transport and header rows.' };

  let client: Awaited<ReturnType<typeof openMcpClient>> | undefined;
  try {
    const credentials = await resolveMcpDiscoverHeaders({
      ...parsed.data,
      draftHeaders: parsed.data.headers,
    });
    if ('error' in credentials) return credentials;
    const signal = mcpDiscoverySignal();
    if (!(await mcpHostAllowed(parsed.data.url, signal))) return { error: mcpPrivateHostError };
    client = await openMcpClient({ ...parsed.data, headers: credentials.headers }, signal);
    const remote = await listRemoteTools(client, signal);
    const tools = await Promise.all(
      Object.entries(remote).map(async ([name, tool]) => ({
        name,
        description: typeof tool.description === 'string' ? tool.description.slice(0, 500) : '',
        fingerprint: await mcpToolFingerprint(tool),
      })),
    );
    return { tools: tools.sort((a, b) => a.name.localeCompare(b.name)) };
  } catch {
    return {
      error: 'The server did not list its tools. Check the address, the key and how it is reached.',
    };
  } finally {
    try {
      await client?.close();
    } catch {
      // Best-effort.
    }
  }
}
