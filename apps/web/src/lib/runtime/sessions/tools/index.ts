import { evaluationResults } from '@/lib/runtime/evaluation';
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
  const recorded = await evaluationResults(context.session);
  // Listing remote tools already contacts their servers, which an evaluation never does.
  const offered = recorded ? sources.filter((source) => source !== mcpTools) : sources;
  const loaded = await Promise.all(offered.map(async (source) => await source(context)));
  const boxes = loaded.map((entry) =>
    'tools' in entry ? entry : { tools: entry, close: () => Promise.resolve() },
  );
  const tools = boxes.flatMap((box) => box.tools);
  return {
    tools: recorded ? evaluationTools(tools, recorded) : tools,
    close: async () => {
      await Promise.allSettled(boxes.map(({ close }) => close()));
    },
  };
}
