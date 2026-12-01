import type { Tool } from 'ai';

import { mcpToolId } from '@/lib/mcp-allowlist';
import type { PolicyContext } from '@/lib/policy/gateway';
import { type McpConnectionStatus, mcpToolAlias } from '@/lib/runtime/mcp';
import type { SimulationResult } from '@/lib/runtime/simulation';
import { fixtureTool, type ToolFixture } from '@/lib/runtime/tool-fixtures';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { matchingException, type ToolStage } from '@/lib/tool-access';

const names: Record<string, string> = {
  search_follow_candidates: 'x.follow',
  x_keep: 'x.unfollow',
  email_send: 'email.send',
  search_knowledge: 'knowledge.search',
  search_memory: 'memory.search',
  search_history: 'history.search',
  search_publishing_history: 'history.search',
  begin_introduction: 'people.introduce',
  propose_introduction: 'people.introduce',
  search_people: 'people.search',
  wait_for_reply: 'commitments.wait_for_reply',
  schedule_follow_up: 'commitments.schedule_follow_up',
};

export function availableStageTools(
  policy: PolicyContext,
  connections: McpConnectionStatus[],
  stage: ToolStage,
  tools: Record<string, Tool>,
  recording?: { result: SimulationResult; gate: ToolStepGate; fixtures?: ToolFixture[] },
) {
  const aliases = new Map(Object.entries(names));
  for (const id of policy.enabledTools) aliases.set(id.replaceAll('.', '_'), id);
  for (const connection of connections) {
    for (const name of connection.tools)
      aliases.set(mcpToolAlias(connection.name, name), mcpToolId(connection.name, name));
  }
  return Object.fromEntries(
    Object.entries(tools).flatMap(([name, tool]) => {
      const id = aliases.get(name) ?? name;
      if (name === 'schedule_publication' && stage !== 'main') return [];
      if (matchingException(policy.toolExceptions ?? [], id, { ...policy.toolContext, stage }))
        return [];
      if (['treg_find', 'treg_call', 'treg_result'].includes(name)) {
        const visible = policy.enabledTools.some(
          (capability) =>
            /^treg\.(lookup|write)\./.test(capability) &&
            !matchingException(policy.toolExceptions ?? [], capability, {
              ...policy.toolContext,
              stage,
            }),
        );
        if (!visible) return [];
      }
      // Local replay reads use current grants and rebuild their own citation registries.
      const exposed =
        recording && !['treg_find', 'load_skill', 'search_knowledge'].includes(name)
          ? fixtureTool(
              tool,
              name,
              id,
              policy,
              stage,
              recording.result,
              recording.gate,
              recording.fixtures,
            )
          : tool;
      return [[name, exposed]];
    }),
  );
}
