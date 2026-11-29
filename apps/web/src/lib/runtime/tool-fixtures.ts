import type { Tool } from 'ai';
import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { mcpToolId, mcpToolIsReadOnly, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import { redactValue } from '@/lib/observability/redact';
import { loadPolicyContext, type PolicyContext } from '@/lib/policy/gateway';
import { addWebCitation } from '@/lib/runtime/research/tools';
import { publicPageUrl } from '@/lib/runtime/research/urls';
import type { SimulationResult } from '@/lib/runtime/simulation';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { agentTregKey, hashContract } from '@/lib/runtime/treg/catalog';
import {
  agentMcpConnections,
  agentSkills,
  mcpConnections,
  skills,
  tregCatalog,
} from '@/lib/schema';
import { matchingException, type ToolStage } from '@/lib/tool-access';

export type ToolFixture = { tool: string; inputHash: string; output: unknown };

async function canReplay(policy: PolicyContext, id: string, stage: ToolStage) {
  const fresh = await loadPolicyContext(policy.agentId, policy.actor, policy.runId);
  if (
    !fresh ||
    ['paused', 'stopped'].includes(fresh.lifecycle) ||
    (id.startsWith('skill:') &&
      matchingException(fresh.toolExceptions ?? [], 'load_skill', {
        ...fresh.toolContext,
        stage,
      })) ||
    matchingException(fresh.toolExceptions ?? [], id, { ...fresh.toolContext, stage })
  )
    return false;
  if (id.startsWith('treg.lookup.') || id.startsWith('treg.write.')) {
    if (!fresh.enabledTools.includes(id)) return false;
    const [entry] = await db().select().from(tregCatalog).where(eq(tregCatalog.id, id));
    if (!entry) return false;
    if (!entry.contract.privateBinding) return true;
    const key = await agentTregKey(db(), policy.agentId);
    return Boolean(key && hashContract(key) === entry.contract.credentialBinding);
  }
  if (id.startsWith('skill:'))
    return (
      (
        await db()
          .select({ id: skills.id })
          .from(agentSkills)
          .innerJoin(skills, eq(skills.id, agentSkills.skillId))
          .where(and(eq(agentSkills.agentId, policy.agentId), eq(skills.name, id.slice(6))))
      ).length > 0
    );
  if (id.startsWith('mcp:')) {
    const rows = await db()
      .select({
        name: mcpConnections.name,
        allow: mcpConnections.toolAllowlist,
        grants: agentMcpConnections.toolNames,
      })
      .from(agentMcpConnections)
      .innerJoin(mcpConnections, eq(mcpConnections.id, agentMcpConnections.connectionId))
      .where(eq(agentMcpConnections.agentId, policy.agentId));
    return rows.some((r) =>
      r.grants.some(
        (n) => mcpToolId(r.name, n) === id && mcpToolIsReadOnly(normalizeMcpAllowlist(r.allow), n),
      ),
    );
  }
  return (
    fresh.enabledTools.includes(id) ||
    id === 'history.search' ||
    id === 'memory.search' ||
    (id === 'people.introduce' && Boolean(fresh.introductionAssignmentId))
  );
}
export function fixtureTool(
  original: Tool,
  alias: string,
  canonical: string,
  policy: PolicyContext,
  stage: ToolStage,
  result: SimulationResult,
  gate: ToolStepGate,
  fixtures?: ToolFixture[],
): Tool {
  const execute = original.execute;
  if (!execute) return original;
  return {
    ...original,
    execute: async (input: unknown, options) => {
      const params = input as { name?: string; id?: string } | null;
      const id =
        alias === 'load_skill' && typeof params?.name === 'string'
          ? 'skill:' + params.name
          : (alias === 'treg_call' || alias === 'treg_result') && typeof params?.id === 'string'
            ? params.id
            : canonical;
      const inputHash = hashContract(input);
      if (fixtures) {
        if (!gate.tryConsume()) return { error: 'Maximum tool steps reached.' };
        const allowed = await canReplay(policy, id, stage);
        const saved = allowed && fixtures.find((f) => f.tool === id && f.inputHash === inputHash);
        const error = allowed
          ? 'No recorded result for these inputs.'
          : 'The grant is unavailable here.';
        (result.toolCalls ??= []).push({
          tool: id,
          args: {},
          result: saved ? { fixture: true } : null,
          policy: saved ? 'allow' : 'deny',
          ...(!saved && { error }),
        });
        if (!saved) return { error };
        const output = structuredClone(saved.output);
        if (
          id.startsWith('web.') &&
          output &&
          typeof output === 'object' &&
          'untrustedResults' in output &&
          Array.isArray(output.untrustedResults)
        ) {
          return {
            ...output,
            untrustedResults: output.untrustedResults.map((page: unknown) => {
              if (
                !page ||
                typeof page !== 'object' ||
                !('url' in page) ||
                typeof page.url !== 'string' ||
                !publicPageUrl(page.url) ||
                !('title' in page) ||
                typeof page.title !== 'string' ||
                !('excerpt' in page) ||
                typeof page.excerpt !== 'string'
              )
                return { citation: null };
              return {
                ...page,
                citation: addWebCitation(result, {
                  url: page.url,
                  title: page.title,
                  excerpt: page.excerpt,
                }),
              };
            }),
          };
        }
        if (
          id.startsWith('treg.') &&
          output &&
          typeof output === 'object' &&
          'untrustedResult' in output &&
          typeof output.untrustedResult === 'string'
        ) {
          const evidence = (result.treg ??= []);
          if (evidence.length >= 20) return { ...output, tregCitation: undefined };
          if (output.untrustedResult)
            return {
              ...output,
              tregCitation: evidence.push({
                operation: id,
                excerpt: output.untrustedResult.slice(0, 1200),
              }),
            };
        }
        return output;
      }
      const output: unknown = await execute(input, options);
      // Private memory, skill bodies, and raw remote MCP responses stay out of history.
      if (!canonical.startsWith('treg') && !canonical.startsWith('web.')) return output;
      const safe = redactValue(output, { captureContent: true });
      const encoded = JSON.stringify(safe);
      const saved = (result.toolFixtures ??= []);
      if (
        encoded &&
        encoded.length <= 18_000 &&
        saved.length < 20 &&
        !(
          safe &&
          typeof safe === 'object' &&
          ('error' in safe || ('status' in safe && safe.status === 'deny'))
        )
      )
        saved.push({ tool: id, inputHash, output: safe });
      return output;
    },
  };
}
