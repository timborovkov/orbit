import { expect, test } from 'bun:test';

import { budgetDefaults } from '@/lib/budgets';
import { mcpToolId, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import { evaluateActionForTest, evaluateCandidate } from '@/lib/policy/gateway';
import {
  connectMcpClient,
  decodeMcpHeaders,
  mcpHeadersFromRows,
  mcpHostAllowed,
  mcpPrivateHostError,
  mcpToolAlias,
  sameMcpEndpoint,
} from '@/lib/runtime/mcp';
import { encryptSecret } from '@/lib/runtime/secrets';
import { LOAD_SKILL_TOOL } from '@/lib/runtime/skills';

const policy = {
  actor: 'test@example.com',
  agentId: '00000000-0000-4000-8000-000000000001',
  lifecycle: 'shadow' as const,
  executionContext: 'standard' as const,
  enabledTools: [] as string[],
  approvalTools: [] as string[],
  consentRequiredTools: [],
  approvalSpendCents: null as number | null,
  approvalExpiresAfterHours: null as number | null,
  budgets: budgetDefaults,
  globalPaused: false,
  usage: {
    spendMicros: BigInt(0),
    requests: 0,
    outboundActions: 0,
    month: { spendMicros: BigInt(0), requests: 0, outboundActions: 0 },
  },
};

test('MCP allowlist normalization keeps legacy strings mutating', () => {
  expect(normalizeMcpAllowlist(['search', { name: 'get', readOnly: true }])).toEqual([
    { name: 'search', readOnly: false },
    { name: 'get', readOnly: true },
  ]);
  expect(normalizeMcpAllowlist([])).toBeNull();
});

test('MCP credentials are scoped to the full URL and transport', () => {
  const previous = process.env.ORBIT_ENCRYPTION_KEY;
  process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
  try {
    const id = '00000000-0000-4000-8000-0000000000aa';
    const headers = mcpHeadersFromRows([{ key: 'Authorization', value: ' Bearer fixture ' }]);
    expect(headers).toEqual({ Authorization: 'Bearer fixture' });
    expect(decodeMcpHeaders(id, encryptSecret(id, JSON.stringify(headers)))).toEqual(headers);
    expect(mcpHeadersFromRows([{ key: 'Authorization', value: '   ' }])).toBeUndefined();
    const saved = { url: 'https://example.test/mcp', transport: 'http' } as const;
    expect(sameMcpEndpoint(saved, { ...saved, url: 'https://example.test:443/mcp' })).toBe(true);
    expect(sameMcpEndpoint(saved, { ...saved, url: 'https://example.test/other' })).toBe(false);
    expect(sameMcpEndpoint(saved, { ...saved, url: 'https://different.test/mcp' })).toBe(false);
    expect(sameMcpEndpoint(saved, { ...saved, transport: 'sse' })).toBe(false);
  } finally {
    if (previous) process.env.ORBIT_ENCRYPTION_KEY = previous;
    else delete process.env.ORBIT_ENCRYPTION_KEY;
  }
});

test('policy requires a separate MCP tool grant when a proposal allowlist is set', () => {
  const base = {
    lifecycle: 'shadow' as const,
    executionContext: 'standard' as const,
    enabledTools: ['like'],
    consentRequiredTools: [],
    budgets: budgetDefaults,
    globalPaused: false,
  };
  expect(
    evaluateActionForTest(base, {
      type: LOAD_SKILL_TOOL,
      idempotencyKey: 's1',
      readOnly: true,
    }).decision,
  ).toBe('allow');
  expect(
    evaluateActionForTest(base, {
      type: mcpToolId('crm', 'search'),
      idempotencyKey: 'm1',
      readOnly: true,
    }).decision,
  ).toBe('deny');
  expect(evaluateActionForTest(base, { type: 'reply', idempotencyKey: 'r1' }).decision).toBe(
    'deny',
  );
});

test('MCP servers on private addresses need their host allowed', async () => {
  for (const url of [
    'http://169.254.169.254/latest',
    'http://10.0.0.8/mcp',
    'http://[::1]:8090/mcp',
    'http://localhost:9000/mcp',
  ])
    expect(await mcpHostAllowed(url)).toBe(false);
  expect(await mcpHostAllowed('https://1.1.1.1/mcp')).toBe(true);
  // Every session connects through here, so a saved private address is never reached.
  await expect(
    connectMcpClient({
      id: '00000000-0000-4000-8000-000000000030',
      name: 'private',
      url: 'http://127.0.0.1:9/mcp',
      transport: 'http',
      encryptedHeaders: null,
      toolAllowlist: null,
      grantedTools: [],
    }),
  ).rejects.toThrow(mcpPrivateHostError);
});

test('MCP model-facing aliases are OpenAI-compatible while policy keeps canonical ids', () => {
  const alias = mcpToolAlias('crm', 'search');
  expect(alias).toMatch(/^mcp_crm_search_[a-f0-9]{6}$/);
  expect(alias).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  expect(mcpToolId('crm', 'search')).toBe('mcp:crm:search');
  const long = mcpToolAlias('a'.repeat(80), 'b'.repeat(80));
  expect(long.length).toBeLessThanOrEqual(64);
  expect(long).toMatch(/^[a-zA-Z0-9_-]+$/);
  // Sanitized name collisions across connections stay distinct via the digest.
  expect(mcpToolAlias('a_b', 'c')).not.toBe(mcpToolAlias('a', 'b_c'));
});

test('load_skill and read-only MCP do not require spare inference quota', () => {
  const saturated = {
    lifecycle: 'shadow' as const,
    executionContext: 'standard' as const,
    enabledTools: [] as string[],
    approvalTools: [] as string[],
    consentRequiredTools: [],
    approvalSpendCents: null as number | null,
    approvalExpiresAfterHours: null as number | null,
    budgets: {
      ...budgetDefaults,
      dailyRequests: 12,
      monthlyRequests: 12,
      dailySpendCents: 1,
      monthlySpendCents: 1,
    },
    globalPaused: false,
    usage: {
      // The model call's reservation filled both request and spend caps for the day/month.
      spendMicros: BigInt(10_000),
      requests: 12,
      outboundActions: 0,
      month: { spendMicros: BigInt(10_000), requests: 12, outboundActions: 0 },
    },
  };
  expect(
    evaluateActionForTest(saturated, {
      type: LOAD_SKILL_TOOL,
      readOnly: true,
      idempotencyKey: 'skill-no-extra-request',
    }).decision,
  ).toBe('allow');
  expect(
    evaluateCandidate(
      { ...policy, ...saturated },
      {
        type: mcpToolId('crm', 'search'),
        readOnly: true,
        idempotencyKey: 'mcp-no-extra-request',
      },
      null,
      true,
    ).decision,
  ).toBe('allow');
  // Unrelated read-only tools still see the filled spend reservation.
  expect(
    evaluateActionForTest(saturated, {
      type: 'knowledge.search',
      readOnly: true,
      idempotencyKey: 'other-read-only',
    }).decision,
  ).toBe('deny');
});
