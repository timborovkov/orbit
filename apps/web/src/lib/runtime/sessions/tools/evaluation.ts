import { z } from 'zod';

import { type SessionTool, sessionTool } from '@/lib/runtime/sessions/types';
import { LOAD_SKILL_TOOL } from '@/lib/runtime/skills';
import { hashContract } from '@/lib/runtime/treg/catalog';
import type { RecordedResult } from '@/lib/schema';

/** Reads that stay inside Orbit and answer the same for every version. */
const LOCAL_READS = ['search_knowledge', LOAD_SKILL_TOOL];

/**
 * Tools for an evaluation: a read answers with the result its case recorded for the same input,
 * and never reaches a service. Writes need no change, because the policy gateway suppresses them
 * in every simulated session and the engine then does not execute them.
 */
export function evaluationTools(tools: readonly SessionTool[], recorded: RecordedResult[]) {
  const loaded = new Set(tools.map(({ name }) => name));
  // A connector that has to be contacted to list its tools stays out, so a case brings along the
  // tools it recorded. Results recorded before sessions are named after a grant, not a tool.
  const absent = new Set(
    recorded.map(({ tool }) => tool).filter((name) => /^[\w-]+$/.test(name) && !loaded.has(name)),
  );
  return [
    ...tools.map((tool) =>
      tool.effect === 'read' && !LOCAL_READS.includes(tool.name)
        ? replay(tool, recorded, (input) => tool.action(input))
        : tool,
    ),
    ...[...absent].map((name) =>
      replay(
        {
          name,
          description:
            'A connected tool. This evaluation only has the results that were recorded for its case.',
          input: z.record(z.string(), z.unknown()),
        },
        recorded,
      ),
    ),
  ];
}

function replay(
  tool: Pick<SessionTool, 'name' | 'description' | 'input'>,
  recorded: RecordedResult[],
  actionOf?: Extract<SessionTool, { effect: 'read' | 'write' }>['action'],
) {
  return sessionTool({
    name: tool.name,
    description: tool.description,
    input: tool.input,
    effect: 'internal',
    execute: async (input) => {
      const inputHash = hashContract(input);
      const same = recorded.filter((result) => result.inputHash === inputHash);
      let found = same.find((result) => result.tool === tool.name);
      if (!found && same.length && actionOf) {
        // Results recorded before sessions, or by hand, carry the name of the grant.
        const action = await actionOf(input);
        if ('type' in action) found = same.find((result) => result.tool === action.type);
      }
      if (found) return { result: found.output };
      const inputs = recorded.flatMap((result) =>
        result.tool === tool.name && result.input ? [result.input] : [],
      );
      return {
        result: {
          error: 'Not available in this evaluation.',
          ...(inputs.length && { recordedInputs: inputs }),
        },
      };
    },
  });
}
