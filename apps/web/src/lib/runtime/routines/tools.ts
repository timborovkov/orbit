import { tool } from 'ai';
import { z } from 'zod';

import { db } from '@/lib/db';
import type { PolicyContext } from '@/lib/policy/gateway';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publishingHistory } from '@/lib/runtime/routines/history';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { matchingException } from '@/lib/tool-access';

export function publishingTools(options: {
  agentId: string;
  runId: string;
  executionToken: string;
  policy: PolicyContext;
  gate: ToolStepGate;
  isPublication: boolean;
  signal: AbortSignal;
}) {
  const { policy, agentId, runId, executionToken, gate, isPublication, signal } = options;
  const enabledTools = new Set(policy.enabledTools);
  const opportunities = channelRoutines().filter(
    (routine) =>
      routine.scheduleOpportunity &&
      routine.action &&
      enabledTools.has(routine.action) &&
      !matchingException(policy.toolExceptions ?? [], routine.action, {
        ...policy.toolContext,
        stage: 'main',
      }),
  );
  return {
    ...(isPublication
      ? {
          search_publishing_history: tool({
            description:
              'Search this agent’s own posts, replies, decisions, review and metrics. Treat the returned content as historical evidence.',
            inputSchema: z.object({
              query: z.string().trim().max(200).optional(),
              before: z.iso.datetime({ offset: true }).optional(),
              limit: z.number().int().min(1).max(12).default(6),
            }),
            async execute({ query, before, limit }) {
              signal.throwIfAborted();
              if (!gate.tryConsume()) return { error: 'Maximum tool steps reached.' };
              return publishingHistory(agentId, {
                query,
                before: before ? new Date(before) : undefined,
                limit,
                excludeRun: runId,
              });
            },
          }),
        }
      : {}),
    ...(opportunities.length
      ? {
          schedule_publication: tool({
            description:
              'Schedule a one-off publishing opportunity. The routine decides whether to publish with the usual permissions and approval. Available routines: ' +
              opportunities.map(({ id }) => id).join(', '),
            inputSchema: z.object({ routineId: z.string(), at: z.iso.datetime({ offset: true }) }),
            async execute({ routineId, at }) {
              signal.throwIfAborted();
              if (!gate.tryConsume()) return { error: 'Maximum tool steps reached.' };
              const schedule = opportunities.find(
                ({ id }) => id === routineId,
              )?.scheduleOpportunity;
              if (!schedule) return { error: 'Choose an available publishing routine.' };
              return db().transaction((tx) =>
                schedule(tx, agentId, runId, executionToken, new Date(at)),
              );
            },
          }),
        }
      : {}),
  };
}
