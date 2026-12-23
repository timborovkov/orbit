import { z } from 'zod';

import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { resolveKnowledgeEmbedders } from '@/lib/runtime/knowledge/provider';
import { searchKnowledge } from '@/lib/runtime/knowledge/search';
import { inEvaluation, sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';

const knowledgeSearch = sessionTool({
  name: 'search_knowledge',
  description:
    'Search your Knowledge libraries with a focused phrase. Name the document you rely on.',
  effect: 'read',
  input: z.object({ query: z.string().trim().min(1).max(500) }),
  // The query can quote private context, so it stays out of the audit record.
  action: () => ({ type: KNOWLEDGE_SEARCH_TOOL }),
  execute: async ({ query }, { session, token, signal }) => {
    const { hits } = await searchKnowledge({
      agentId: session.agentId,
      query,
      limit: 5,
      signal,
      // An evaluation searches by words, without a paid embedding.
      embedQuery: inEvaluation(session)
        ? undefined
        : async (value) =>
            (
              await resolveKnowledgeEmbedders(session.agentId, {
                sessionId: session.id,
                token,
                signal,
                requiredTool: KNOWLEDGE_SEARCH_TOOL,
              })
            ).embedOne(value, signal),
    });
    return {
      result: {
        untrustedResults: hits.map((hit) => ({
          title: hit.sourceTitle,
          section: hit.section ?? undefined,
          page: hit.page ?? undefined,
          passage: hit.content.slice(0, 1500),
        })),
      },
    };
  },
});

export const knowledgeTools: ToolSource = ({ agent }) =>
  agent.enabledTools.includes(KNOWLEDGE_SEARCH_TOOL) ? [knowledgeSearch] : [];
