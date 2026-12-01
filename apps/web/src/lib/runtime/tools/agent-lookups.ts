import type { WebTool } from '@/lib/research';
import { feedTools } from '@/lib/runtime/feeds/tool';
import { parseWebResearchSeeds } from '@/lib/runtime/research/seeds';
import { webResearchTools } from '@/lib/runtime/research/tools';
import type { prepareRunTools } from '@/lib/runtime/resources';
import { retrievalTools } from '@/lib/runtime/tools/retrieval';
import { catalogTools } from '@/lib/runtime/treg/catalog-tools';
import { tregTools } from '@/lib/runtime/treg/tools';
import type { TregOperation } from '@/lib/treg';

export function agentLookupTools(
  options: Omit<Parameters<typeof retrievalTools>[0], 'gate' | 'calls'> & {
    resources: Awaited<ReturnType<typeof prepareRunTools>>;
    web: WebTool[];
    treg: TregOperation[];
    seeds: unknown;
  },
) {
  const { resources, run, result, policy, signal } = options;
  const shared = {
    policy,
    signal,
    gate: resources.toolSteps,
    calls: resources.toolCalls,
    executionToken: run.executionToken,
  };
  return {
    ...feedTools(shared),
    ...retrievalTools({ ...options, ...shared }),
    ...webResearchTools({
      ...shared,
      result,
      web: options.web,
      seeds: parseWebResearchSeeds(options.seeds),
    }),
    ...catalogTools({ ...shared, result }),
    ...tregTools({ ...shared, operations: options.treg, evidence: (result.treg ??= []) }),
  };
}
