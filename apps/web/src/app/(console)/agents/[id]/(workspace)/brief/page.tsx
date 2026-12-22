import { notFound } from 'next/navigation';

import { AgentBrief } from '@/app/agent-brief';
import { AgentKnowledge } from '@/app/agent-knowledge';
import { OpenTarget } from '@/app/open-target';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { getAgent } from '@/lib/server/agent-queries';
import {
  canReadPages,
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import { countAgentMemories } from '@/lib/server/memory-queries';
import { listAgentSkillIds, listSkillSummaries } from '@/lib/server/skills-queries';
import { storageConfigured } from '@/lib/storage/objects';

/** Who the agent is, how it works and what it knows. */
export default async function AgentBriefPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, documents, libraries, { items: skills }, skillIds, memories, linksReady] =
    await Promise.all([
      getAgent(id),
      listKnowledgeDocuments(id),
      listGrantedKnowledgeLibraries(id),
      listSkillSummaries(),
      listAgentSkillIds(id),
      countAgentMemories(id),
      canReadPages(id),
    ]);
  if (!view) notFound();
  const { agent, current } = view;
  const storageReady = storageConfigured();
  return (
    <div className="reading-column">
      <AgentBrief
        id={id}
        name={agent.name}
        pictureKey={agent.pictureKey}
        version={current.version}
        config={current.config}
        storageReady={storageReady}
      />
      <AgentKnowledge
        agentId={id}
        name={agent.name}
        documents={documents}
        libraries={libraries}
        skills={skills}
        skillIds={skillIds}
        memories={memories}
        searches={agent.enabledTools.includes(KNOWLEDGE_SEARCH_TOOL)}
        storageReady={storageReady}
        linksReady={linksReady}
      />
      <OpenTarget />
    </div>
  );
}
