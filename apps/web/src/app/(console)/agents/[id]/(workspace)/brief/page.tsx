import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AgentBrief } from '@/app/agent-brief';
import { KnowledgeWorkbench } from '@/app/knowledge-workbench';
import { OpenTarget } from '@/app/open-target';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { SkillPicker } from '@/app/resource-pickers';
import { agentLinks } from '@/lib/agent-links';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { getAgent } from '@/lib/server/agent-queries';
import {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';
import { listAgentSkillIds, listSkillSummaries } from '@/lib/server/skills-queries';
import { storageConfigured } from '@/lib/storage/objects';

/** Who the agent is, how it works and what it knows. */
export default async function AgentBriefPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, documents, sharedLibraries, { items: skills }, skillIds] = await Promise.all([
    getAgent(id),
    listKnowledgeDocuments(id),
    listGrantedKnowledgeLibraries(id),
    listSkillSummaries(),
    listAgentSkillIds(id),
  ]);
  if (!view) notFound();
  const { agent, current } = view;
  const storageReady = storageConfigured();
  return (
    <>
      <AgentBrief
        id={id}
        name={agent.name}
        pictureKey={agent.pictureKey}
        configurationId={current.id}
        version={current.version}
        config={current.config}
        storageReady={storageReady}
      />
      <section id="knowledge">
        <KnowledgeWorkbench
          agentId={id}
          documents={documents}
          sharedLibraries={sharedLibraries}
          storageReady={storageReady}
          searchEnabled={agent.enabledTools.includes(KNOWLEDGE_SEARCH_TOOL)}
        />
      </section>
      <section id="skills">
        <SkillPicker agentId={id} skills={skills} selectedIds={skillIds} />
      </section>
      <p>
        <Link className="text-action" href={agentLinks.memory(id)}>
          What it remembers
        </Link>
      </p>
      <PendingRunRefresh
        active={
          documents.some(({ status }) => status === 'pending' || status === 'processing') ||
          sharedLibraries.some((library) => library.pendingCount > 0)
        }
      />
      <OpenTarget />
    </>
  );
}
