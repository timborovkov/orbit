import { createHash } from 'node:crypto';

import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { asSchema, type Tool } from 'ai';
import { eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import {
  type McpAllowedTool,
  type McpToolAllowlistJson,
  normalizeMcpAllowlist,
} from '@/lib/mcp-allowlist';
import { isPublicPage } from '@/lib/runtime/research/urls';
import { decryptSecret } from '@/lib/runtime/secrets';
import { hashContract } from '@/lib/runtime/treg/catalog';
import { mcpConnections, type McpTransport } from '@/lib/schema';

export interface McpConnectionConfig {
  id: string;
  name: string;
  url: string;
  transport: McpTransport;
  encryptedHeaders: string | null;
  /** Structured allowlist, or legacy `string[]` (normalized at load). */
  toolAllowlist: McpToolAllowlistJson | McpAllowedTool[] | null;
  grantedTools: string[];
}

/**
 * Model-facing tool key for OpenAI-compatible providers (letters, digits, `_`, `-`, ≤64).
 * Always suffixes a digest of the canonical pair so aliases stay unique across connections
 * (e.g. `a_b`/`c` vs `a`/`b_c`). Canonical `mcpToolId` stays on authorizeAction / audit.
 */
export function mcpToolAlias(connectionName: string, toolName: string) {
  const sanitize = (value: string) =>
    value.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const left = sanitize(connectionName) || 'conn';
  const right = sanitize(toolName) || 'tool';
  const prefix = 'mcp_';
  const digest = createHash('sha256')
    .update(`${connectionName}\0${toolName}`)
    .digest('hex')
    .slice(0, 6);
  const suffix = `_${digest}`;
  const budget = 64 - prefix.length - suffix.length;
  const head = `${left}_${right}`.slice(0, Math.max(1, budget));
  return `${prefix}${head}${suffix}`;
}

export function mcpHeadersFromRows(rows: { key: string; value: string }[]) {
  const entries = rows.flatMap(({ key, value }) => {
    const trimmed = value.trim();
    return trimmed ? [[key, trimmed] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export const mcpEndpointHeaderError =
  'Replace or clear stored headers before changing the MCP endpoint.';

export function sameMcpEndpoint(
  saved: { url: string; transport: McpTransport },
  draft: { url: string; transport: McpTransport },
) {
  return (
    saved.transport === draft.transport && URL.parse(saved.url)?.href === URL.parse(draft.url)?.href
  );
}

/** Decrypt stored MCP auth headers. Never return ciphertext or secrets to the browser. */
export function decodeMcpHeaders(connectionId: string, encryptedHeaders: string | null) {
  if (!encryptedHeaders) return undefined;
  try {
    const raw = decryptSecret(connectionId, encryptedHeaders);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string' && key.length && value.length) {
        headers[key] = value;
      }
    }
    return Object.keys(headers).length ? headers : undefined;
  } catch {
    return undefined;
  }
}

export const mcpPrivateHostError =
  'This server is on a private address. Add its host to MCP_PRIVATE_HOSTS to allow it.';

/**
 * An MCP server must be public unless the deployment names its host. Otherwise a connection
 * could reach the worker, storage or a cloud metadata service on the private network.
 */
export async function mcpHostAllowed(value: string, signal?: AbortSignal) {
  const url = new URL(value);
  const allowed = (process.env.MCP_PRIVATE_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase());
  return (
    allowed.includes(url.hostname.toLowerCase()) ||
    (await isPublicPage(url, signal ?? AbortSignal.timeout(5_000)))
  );
}

/** What an administrator approves about a tool: everything of it the model reads. */
export async function mcpToolFingerprint(tool: Tool) {
  return hashContract({
    title: tool.title ?? null,
    description: tool.description ?? null,
    input: await asSchema(tool.inputSchema).jsonSchema,
  });
}

/** Pin tools allowed before pinning existed, or typed by hand, to what the server offers now. */
export async function pinMcpTools(
  connection: Pick<McpConnectionConfig, 'id' | 'url' | 'transport'>,
  fingerprints: Record<string, string>,
) {
  await db().transaction(async (tx) => {
    const [row] = await tx
      .select({
        url: mcpConnections.url,
        transport: mcpConnections.transport,
        allowlist: mcpConnections.toolAllowlist,
      })
      .from(mcpConnections)
      .where(eq(mcpConnections.id, connection.id))
      .for('update');
    const allowlist = normalizeMcpAllowlist(row?.allowlist);
    if (!row || !allowlist || !sameMcpEndpoint(row, connection)) return;
    await tx
      .update(mcpConnections)
      .set({
        toolAllowlist: allowlist.map((tool) =>
          !tool.fingerprint && fingerprints[tool.name]
            ? { ...tool, fingerprint: fingerprints[tool.name] }
            : tool,
        ),
      })
      .where(eq(mcpConnections.id, connection.id));
  });
}

export async function connectMcpClient(
  connection: McpConnectionConfig,
  signal?: AbortSignal,
): Promise<MCPClient> {
  const headers = decodeMcpHeaders(connection.id, connection.encryptedHeaders);
  if (connection.encryptedHeaders && !headers)
    throw new Error('Stored MCP headers are unavailable.');
  return await openMcpClient(
    {
      ...connection,
      headers,
    },
    signal,
  );
}

export function mcpDiscoverySignal(signal?: AbortSignal, timeoutMs = 30_000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function openMcpClient(
  connection: { url: string; transport: McpTransport; headers?: Record<string, string> },
  signal?: AbortSignal,
) {
  return await createMCPClient({
    transport: {
      type: connection.transport,
      url: connection.url,
      headers: connection.headers,
      redirect: 'error',
      fetch: Object.assign(
        async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const target = input instanceof Request ? input.url : String(input);
          // Checked per request: the SSE transport takes its endpoint from the server.
          if (!(await mcpHostAllowed(target, init?.signal ?? undefined)))
            throw new Error(mcpPrivateHostError);
          if (init?.method !== 'DELETE') return fetch(input, init);
          // Legacy Streamable HTTP terminates the session with a separate DELETE.
          const timeout = AbortSignal.timeout(2_000);
          const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
          return fetch(input, { ...init, signal });
        },
        fetch,
      ),
    },
    // Prefer classic initialize so admin-defined HTTP/SSE servers do not need
    // modern protocol discovery; discovery can be enabled later if required.
    protocolVersionDiscovery: false,
    initializationOptions: { signal: mcpDiscoverySignal(signal) },
  });
}

/** List tools with a hard deadline; `client.tools()` does not accept AbortSignal. */
export async function listRemoteTools(client: MCPClient, signal?: AbortSignal) {
  const combined = mcpDiscoverySignal(signal);
  return await new Promise<Awaited<ReturnType<MCPClient['tools']>>>((resolve, reject) => {
    const onAbort = () => {
      reject(
        combined.reason instanceof Error ? combined.reason : new Error('MCP discovery aborted'),
      );
    };
    if (combined.aborted) {
      onAbort();
      return;
    }
    combined.addEventListener('abort', onAbort, { once: true });
    client.tools().then(
      (tools) => {
        combined.removeEventListener('abort', onAbort);
        resolve(tools);
      },
      (error: unknown) => {
        combined.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('MCP discovery failed'));
      },
    );
  });
}
