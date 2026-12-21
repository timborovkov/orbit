import { expect, test } from 'bun:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';

import type { Principal } from '@/lib/principal';
import { type Authenticate, createMcpHandler } from '@/lib/server/mcp/handler';
import { operations } from '@/lib/server/operations';
import {
  defineOperation,
  OperationFailure,
  operationsForScope,
  runOperation,
  settle,
} from '@/lib/server/operations/registry';
import { matchRoute, pathParameters, queryInput } from '@/lib/server/rest/routes';

const reader: Principal = { actor: 'Laptop CLI (API token)', scope: 'read', credentialId: 't1' };
const operator: Principal = {
  actor: 'ChatGPT (operate grant)',
  scope: 'operate',
  credentialId: 't2',
};

const calls: { name: string; actor: string; input: unknown }[] = [];
const stub = [
  defineOperation({
    name: 'echo',
    title: 'Echo',
    description: 'Echo the input.',
    scope: 'read',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    http: { method: 'GET', path: '/echo' },
    input: z.object({ count: z.number().int().max(3).default(1) }),
    output: z.object({ count: z.number(), at: z.string(), spend: z.string() }),
    handler(input, { actor }) {
      calls.push({ name: 'echo', actor, input });
      return Promise.resolve({ count: input.count, at: new Date(0), spend: BigInt(7) });
    },
  }),
  defineOperation({
    name: 'nudge',
    title: 'Nudge',
    description: 'Change something.',
    scope: 'operate',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    http: { method: 'POST', path: '/nudges/{target}' },
    input: z.object({ target: z.string() }),
    handler(input, { actor }) {
      calls.push({ name: 'nudge', actor, input });
      if (input.target === 'missing') throw new OperationFailure('Agent not found.', 'not_found');
      if (input.target === 'crash') throw new Error('relation "secret_table" does not exist');
      return Promise.resolve({ nudged: input.target });
    },
  }),
];

test('operations above the caller scope are filtered out', () => {
  expect(operationsForScope(stub, 'read').map((operation) => operation.name)).toEqual(['echo']);
  expect(operationsForScope(stub, 'operate').map((operation) => operation.name)).toEqual([
    'echo',
    'nudge',
  ]);
});

test('a handler runs as the principal and returns plain JSON', async () => {
  const result = await runOperation(reader, stub, 'echo', {});
  expect(result).toEqual({
    ok: true,
    data: { count: 1, at: '1970-01-01T00:00:00.000Z', spend: '7' },
  });
  expect(calls.at(-1)).toEqual({ name: 'echo', actor: reader.actor, input: { count: 1 } });
});

test('the scope is checked before input validation and the handler never runs', async () => {
  const before = calls.length;
  const result = await runOperation(reader, stub, 'nudge', { target: 42 });
  expect(result).toMatchObject({ ok: false, kind: 'scope' });
  expect(calls.length).toBe(before);
});

test('invalid input is refused with the validation message', async () => {
  const result = await runOperation(reader, stub, 'echo', { count: 9 });
  expect(result).toMatchObject({ ok: false, kind: 'invalid_input' });
  expect(!result.ok && result.message).toContain('count');
});

test('failures keep their message and internal errors hide theirs', async () => {
  expect(await runOperation(operator, stub, 'nudge', { target: 'missing' })).toEqual({
    ok: false,
    kind: 'not_found',
    message: 'Agent not found.',
  });
  const crash = await runOperation(operator, stub, 'nudge', { target: 'crash' });
  expect(crash).toMatchObject({ ok: false, kind: 'internal', message: 'The operation failed.' });
  expect(await runOperation(operator, stub, 'missing_tool', {})).toMatchObject({
    ok: false,
    kind: 'unknown_operation',
  });
});

test('every registered operation has a unique snake_case name and a JSON Schema input', () => {
  const names = operations.map((operation) => operation.name);
  expect(new Set(names).size).toBe(names.length);
  for (const operation of operations) {
    expect(operation.name).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(z.toJSONSchema(operation.input, { io: 'input' })).toMatchObject({ type: 'object' });
    if (operation.scope === 'read') expect(operation.annotations.readOnlyHint).toBe(true);
    if (!operation.annotations.readOnlyHint) expect(operation.http.method).not.toBe('GET');
    expect(operation.output, operation.name).toBeDefined();
    expect(z.toJSONSchema(operation.output!, { io: 'output' })).toBeObject();
    const properties = Object.keys(
      (z.toJSONSchema(operation.input, { io: 'input' }) as { properties?: object }).properties ??
        {},
    );
    for (const name of pathParameters(operation.http.path)) expect(properties).toContain(name);
  }
  const routes = operations.map(({ http }) => `${http.method} ${http.path}`);
  expect(new Set(routes).size).toBe(routes.length);
});

test('admin operations that change something tell the client to confirm first', () => {
  for (const operation of operations.filter(
    (candidate) => candidate.scope === 'admin' && !candidate.annotations.readOnlyHint,
  ))
    expect(operation.description, operation.name).toContain('explicit confirmation');
  const lifecycle = operations.find((operation) => operation.name === 'set_agent_lifecycle');
  expect(lifecycle?.annotations.destructiveHint).toBe(true);
});

test('service refusals become typed failures', () => {
  expect(() => settle({ error: 'Agent not found.' })).toThrow(
    expect.objectContaining({ kind: 'not_found' }),
  );
  expect(() => settle({ error: 'The configuration changed.' })).toThrow(
    expect.objectContaining({ kind: 'rejected' }),
  );
  expect(settle({ message: 'Saved.' })).toEqual({ message: 'Saved.' });
});

test('REST routes match by method and path and convert query values', () => {
  expect(matchRoute(stub, 'POST', '/nudges/a%20b')).toMatchObject({
    kind: 'operation',
    params: { target: 'a b' },
  });
  expect(matchRoute(stub, 'GET', '/nudges/x')).toEqual({ kind: 'method', allow: ['POST'] });
  expect(matchRoute(stub, 'GET', '/nudges/x/y')).toEqual({ kind: 'none' });
  expect(queryInput(stub[0], new URLSearchParams('count=2&other=3'))).toEqual({
    count: 2,
    other: '3',
  });
});

function endpoint(principal: Principal | null) {
  const authenticate: Authenticate = (header) =>
    Promise.resolve(
      principal && header === 'Bearer good'
        ? { ok: true, principal }
        : { ok: false, status: 401, reason: 'A valid bearer token is required.' },
    );
  return createMcpHandler(authenticate, stub);
}

async function connect(principal: Principal) {
  const handle = endpoint(principal);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('http://orbit.test/api/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer good' } },
      fetch: (input, init) => handle(new Request(input, init)),
    }),
  );
  return client;
}

test('requests without a bearer token are refused with a challenge', async () => {
  const response = await endpoint(reader)(
    new Request('http://orbit.test/api/mcp', {
      method: 'POST',
      headers: { cookie: 'orbit-session=browser', 'content-type': 'application/json' },
      body: '{}',
    }),
  );
  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toStartWith('Bearer');
});

test('only POST is served', async () => {
  const response = await endpoint(reader)(new Request('http://orbit.test/api/mcp'));
  expect(response.status).toBe(405);
});

test('MCP clients see tools for their scope and get tool errors, not protocol failures', async () => {
  const client = await connect(reader);
  expect(client.getInstructions()).toContain('untrusted');
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toEqual(['echo']);
  expect(tools[0].annotations).toMatchObject({ readOnlyHint: true });
  expect(tools[0].outputSchema).toMatchObject({
    type: 'object',
    required: ['count', 'at', 'spend'],
  });
  const refused = await client.callTool({ name: 'nudge', arguments: { target: 'x' } });
  expect(refused.isError).toBe(true);
  const echoed = await client.callTool({ name: 'echo', arguments: { count: 2 } });
  expect(echoed.structuredContent).toMatchObject({ count: 2 });
  await client.close();

  const operating = await connect(operator);
  const crash = await operating.callTool({ name: 'nudge', arguments: { target: 'crash' } });
  expect(crash).toMatchObject({
    isError: true,
    content: [{ type: 'text', text: 'The operation failed.' }],
  });
  await operating.close();
});
