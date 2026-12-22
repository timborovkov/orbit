import { evaluationResults } from '@/lib/runtime/evaluation';
import { actionsTools } from '@/lib/runtime/sessions/tools/actions';
import { browserTools } from '@/lib/runtime/sessions/tools/browser';
import { chatTools } from '@/lib/runtime/sessions/tools/chat';
import { coreTools } from '@/lib/runtime/sessions/tools/core';
import { emailTools } from '@/lib/runtime/sessions/tools/email';
import { evaluationTools } from '@/lib/runtime/sessions/tools/evaluation';
import { knowledgeTools } from '@/lib/runtime/sessions/tools/knowledge';
import { mcpTools } from '@/lib/runtime/sessions/tools/mcp';
import { memoryTools } from '@/lib/runtime/sessions/tools/memory';
import { peopleTools } from '@/lib/runtime/sessions/tools/people';
import { researchTools } from '@/lib/runtime/sessions/tools/research';
import { schedulesTools } from '@/lib/runtime/sessions/tools/schedules';
import { skillsTools } from '@/lib/runtime/sessions/tools/skills';
import { tregTools } from '@/lib/runtime/sessions/tools/treg';
import { xTools } from '@/lib/runtime/sessions/tools/x';
import type { SessionTool, ToolContext } from '@/lib/runtime/sessions/types';

const sources = [
  coreTools,
  actionsTools,
  browserTools,
  chatTools,
  emailTools,
  knowledgeTools,
  mcpTools,
  memoryTools,
  peopleTools,
  researchTools,
  schedulesTools,
  skillsTools,
  tregTools,
  xTools,
];

export interface Toolbox {
  tools: readonly SessionTool[];
  close: () => Promise<void>;
}

/** Everything this session can use. The gateway still decides each call that leaves it. */
export async function loadTools(context: ToolContext): Promise<Toolbox> {
  const [recorded, loaded] = await Promise.all([
    evaluationResults(context.session),
    Promise.all(sources.map(async (source) => await source(context))),
  ]);
  const boxes = loaded.map((entry) =>
    'tools' in entry ? entry : { tools: entry, close: () => Promise.resolve() },
  );
  const all = boxes.flatMap((box) => box.tools);
  // A delegated task returns advice, so it is offered nothing that acts.
  const tools =
    context.session.kind === 'child'
      ? all.filter(({ effect }) => effect === 'internal' || effect === 'read')
      : all;
  return {
    tools: recorded ? evaluationTools(tools, recorded, context.agent.enabledTools) : tools,
    close: async () => {
      await Promise.allSettled(boxes.map(({ close }) => close()));
    },
  };
}
