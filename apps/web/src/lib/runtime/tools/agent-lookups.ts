import type { WebTool } from '@/lib/research';
import { browserTools } from '@/lib/runtime/browser/tools';
import { BROWSER_TASK } from '@/lib/runtime/browser/work';
import { feedTools } from '@/lib/runtime/feeds/tool';
import type { ObservedPost } from '@/lib/runtime/feeds/types';
import { parseWebResearchSeeds } from '@/lib/runtime/research/seeds';
import { webResearchTools } from '@/lib/runtime/research/tools';
import type { prepareRunTools } from '@/lib/runtime/resources';
import { retrievalTools } from '@/lib/runtime/tools/retrieval';
import { catalogTools } from '@/lib/runtime/treg/catalog-tools';
import { tregTools } from '@/lib/runtime/treg/tools';
import { followingTools } from '@/lib/runtime/x/following/tools';
import type { TregOperation } from '@/lib/treg';

export function agentLookupTools(
  options: Omit<Parameters<typeof retrievalTools>[0], 'gate' | 'calls'> & {
    resources: Awaited<ReturnType<typeof prepareRunTools>>;
    web: WebTool[];
    treg: TregOperation[];
    seeds: unknown;
    following?: {
      strategy: string;
      cleanup: string;
      daily: boolean;
      cache: NonNullable<Parameters<typeof feedTools>[0]['pageCache']>;
      observed: Map<string, ObservedPost>;
    };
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
    ...feedTools({
      ...shared,
      pageCache: options.following?.daily ? options.following.cache : undefined,
      onPost: (post) => options.following?.observed.set(post.id, post),
    }),
    ...(options.following &&
      followingTools(
        shared,
        options.following.observed,
        options.following.daily,
        options.following.strategy,
        options.following.cleanup,
      )),
    ...retrievalTools({ ...options, ...shared }),
    ...webResearchTools({
      ...shared,
      result,
      web: options.web,
      seeds: parseWebResearchSeeds(options.seeds),
    }),
    ...catalogTools({ ...shared, result }),
    ...tregTools({ ...shared, operations: options.treg, evidence: (result.treg ??= []) }),
    ...browserTools({ ...shared, tool: BROWSER_TASK }),
  };
}
