import { type Tool, tool } from 'ai';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { mcpToolIsReadOnly, normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import type { PolicyContext } from '@/lib/policy/gateway';
import { browserTools } from '@/lib/runtime/browser/tools';
import { BROWSER_SUBMIT } from '@/lib/runtime/browser/work';
import { introductionTools } from '@/lib/runtime/introductions/tools';
import {
  loadMcpToolsForAgent,
  type McpConnectionConfig,
  mcpToolAlias,
  pinMcpTools,
} from '@/lib/runtime/mcp';
import {
  createLoadSkillTool,
  formatSkillCatalog,
  LOAD_SKILL_TOOL,
  type SkillSummary,
  skillVersionsAttached,
  type ToolCallRecord,
} from '@/lib/runtime/skills';
import { createToolStepGate } from '@/lib/runtime/tool-steps';
import { channelActionTools } from '@/lib/runtime/tools/channel-actions';
import { agentMcpConnections, agentSkills, mcpConnections, skills } from '@/lib/schema';
import { matchingException, type ToolStage } from '@/lib/tool-access';

async function loadAgentSkills(agentId: string): Promise<SkillSummary[]> {
  return await db()
    .select({
      id: skills.id,
      name: skills.name,
      title: skills.title,
      description: skills.description,
      version: skills.version,
      body: skills.body,
    })
    .from(agentSkills)
    .innerJoin(skills, eq(agentSkills.skillId, skills.id))
    .where(eq(agentSkills.agentId, agentId));
}

async function loadAgentMcpConnections(agentId: string): Promise<McpConnectionConfig[]> {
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

/** Build skill catalogue + tools for a run. Caller must close MCP clients. */
export async function prepareRunTools(options: {
  agentId: string;
  policy: PolicyContext;
  executionToken?: string;
  signal?: AbortSignal;
  maxToolSteps?: number;

  onCall?: (record: ToolCallRecord) => void | Promise<void>;
}) {
  const toolCalls: ToolCallRecord[] = [];
  const toolSteps = createToolStepGate(
    options.maxToolSteps ?? options.policy.budgets.maxToolStepsPerRun,
  );
  const [attachedSkills, connections] = await Promise.all([
    loadAgentSkills(options.agentId),
    loadAgentMcpConnections(options.agentId),
  ]);
  const versions = skillVersionsAttached(attachedSkills);
  const record = async (entry: ToolCallRecord) => {
    toolCalls.push(entry);
    await options.onCall?.(entry);
  };

  const tools: Record<string, Tool> = options.executionToken
    ? await introductionTools({
        policy: options.policy,
        executionToken: options.executionToken,
        signal: options.signal,
        toolSteps,
        onCall: record,
      })
    : {};
  if (options.executionToken)
    Object.assign(
      tools,
      await channelActionTools({
        policy: options.policy,
        executionToken: options.executionToken,
        gate: toolSteps,
        calls: toolCalls,
      }),
      browserTools({
        tool: BROWSER_SUBMIT,
        policy: options.policy,
        executionToken: options.executionToken,
        signal: options.signal ?? new AbortController().signal,
        gate: toolSteps,
        calls: toolCalls,
      }),
    );
  if (attachedSkills.length) {
    tools[LOAD_SKILL_TOOL] = createLoadSkillTool({
      skills: attachedSkills,
      policy: options.policy,
      executionToken: options.executionToken,
      versions,
      onCall: record,
      toolSteps,
    });
  }

  const replay = options.policy.executionContext === 'replay';
  const mcp = await loadMcpToolsForAgent({
    connections: replay ? [] : connections,
    policy: options.policy,
    executionToken: options.executionToken,
    signal: options.signal,
    onCall: record,
    toolSteps,
    pin: pinMcpTools,
  });
  if (replay)
    for (const connection of connections) {
      const names = connection.grantedTools.filter((n) =>
        mcpToolIsReadOnly(normalizeMcpAllowlist(connection.toolAllowlist), n),
      );
      mcp.statuses.push({
        connectionId: connection.id,
        name: connection.name,
        status: 'ready',
        tools: names,
      });
      for (const name of names)
        tools[mcpToolAlias(connection.name, name)] = tool({
          description: 'Replay a recorded ' + name + ' result.',
          inputSchema: z.record(z.string(), z.json()),
          execute: () => ({ error: 'No recorded result.' }),
        });
    }
  Object.assign(tools, mcp.tools);

  return {
    skillCatalog: formatSkillCatalog(attachedSkills),
    skillsForStage: (stage: ToolStage) =>
      formatSkillCatalog(
        attachedSkills.filter(
          (skill) =>
            !matchingException(options.policy.toolExceptions ?? [], 'skill:' + skill.name, {
              ...options.policy.toolContext,
              stage,
            }) &&
            !matchingException(options.policy.toolExceptions ?? [], LOAD_SKILL_TOOL, {
              ...options.policy.toolContext,
              stage,
            }),
        ),
      ),
    skillVersions: versions,
    mcpConnections: mcp.statuses,
    tools,
    toolCalls,
    toolSteps,
    close: mcp.close,
  };
}
