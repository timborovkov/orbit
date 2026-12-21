import 'server-only';

// The high-level McpServer validates arguments itself and passes on only parsed
// values; the low-level Server lets the operation registry stay the one validator
// and list tools per caller scope.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import { bearerChallenge } from '@/lib/oauth';
import { reportFailure } from '@/lib/observability/errors';
import type { Principal } from '@/lib/principal';
import { mcpInstructions } from '@/lib/server/mcp/instructions';
import { operations } from '@/lib/server/operations';
import { type Operation, operationsForScope, runOperation } from '@/lib/server/operations/registry';
import { readLimitedText } from '@/lib/server/request-body';

export type Authenticate = (
  authorizationHeader: string | null,
) => Promise<{ ok: true; principal: Principal } | { ok: false; status: 401 | 429; reason: string }>;

/** MCP requires object schemas at the top level; unions keep their anyOf under it. */
function objectSchema(schema: z.ZodType, io: 'input' | 'output') {
  const { $schema: _schema, ...json } = z.toJSONSchema(schema, { io });
  return { ...json, type: 'object' as const };
}

function describeTool(operation: Operation): Tool {
  return {
    name: operation.name,
    title: operation.title,
    description: operation.description,
    inputSchema: objectSchema(operation.input, 'input') as Tool['inputSchema'],
    ...(operation.output
      ? { outputSchema: objectSchema(operation.output, 'output') as Tool['outputSchema'] }
      : {}),
    annotations: { title: operation.title, ...operation.annotations },
  };
}

function toolResult(result: Awaited<ReturnType<typeof runOperation>>): CallToolResult {
  if (!result.ok) {
    if (result.kind === 'internal') reportFailure('web.request', {}, result.error);
    return { isError: true, content: [{ type: 'text', text: result.message }] };
  }
  const { data } = result;
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    ...(data && typeof data === 'object' && !Array.isArray(data)
      ? { structuredContent: data as Record<string, unknown> }
      : {}),
  };
}

function createServer(principal: Principal, registry: readonly Operation[]) {
  const server = new Server(
    { name: 'orbit', version: '0.1.0' },
    { capabilities: { tools: {} }, instructions: mcpInstructions },
  );
  const tools = operationsForScope(registry, principal.scope).map(describeTool);
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  // Calls run against the whole registry so a tool above the caller's scope is
  // refused with a scope error rather than reported as unknown.
  server.setRequestHandler(CallToolRequestSchema, async (request) =>
    toolResult(
      await runOperation(principal, registry, request.params.name, request.params.arguments),
    ),
  );
  return server;
}

/**
 * Stateless Streamable HTTP MCP endpoint: one server per POST, no session.
 * Authentication is bearer-only; the session cookie is never consulted.
 */
export function createMcpHandler(
  authenticate: Authenticate,
  registry: readonly Operation[] = operations,
  /** RFC 9728 metadata URL advertised in 401 challenges so OAuth clients can discover Orbit. */
  resourceMetadataUrl?: () => string,
) {
  return async function handleMcpRequest(request: Request): Promise<Response> {
    if (request.method !== 'POST')
      return Response.json(
        { error: 'Use POST. This endpoint is stateless and has no event stream.' },
        { status: 405, headers: { Allow: 'POST' } },
      );
    const authorization = request.headers.get('authorization');
    const auth = await authenticate(authorization);
    if (!auth.ok) {
      const challenge = bearerChallenge({
        resourceMetadataUrl: resourceMetadataUrl?.(),
        invalidToken: Boolean(authorization),
      });
      return Response.json(
        { error: auth.reason },
        {
          status: auth.status,
          headers: auth.status === 401 ? { 'WWW-Authenticate': challenge } : {},
        },
      );
    }
    // The rate limit counts HTTP requests, so each request may carry only one
    // JSON-RPC message; MCP itself dropped batching in 2025-06-18.
    const text = await readLimitedText(request);
    if (text === null)
      return Response.json({ error: 'The request body is larger than 12 MB.' }, { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (body === undefined || Array.isArray(body))
      return Response.json({ error: 'Send one JSON-RPC message per request.' }, { status: 400 });
    const server = createServer(auth.principal, registry);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      return await transport.handleRequest(request, { parsedBody: body });
    } catch (error) {
      reportFailure('web.request', {}, error);
      return Response.json({ error: 'The MCP request failed.' }, { status: 500 });
    } finally {
      await transport.close();
      await server.close();
    }
  };
}
