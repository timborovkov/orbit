import { Brain, Library, Wrench } from 'lucide-react';

import { saveKnowledgeSearchAccess } from '@/actions/knowledge';
import { saveAgentSkills } from '@/actions/skills';
import { AddKnowledge } from '@/app/add-knowledge';
import { KnowledgeCheck } from '@/app/knowledge-check';
import { DocumentRows } from '@/app/knowledge-documents';
import { KnowledgeDrop } from '@/app/knowledge-drop';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { CheckField } from '@/app/routine-fields';
import { SettingSwitch } from '@/app/setting-switch';
import { EditRow } from '@/components/edit-row';
import { Group } from '@/components/group';
import { SettingRow } from '@/components/setting-row';
import { agentLinks } from '@/lib/agent-links';
import type { KnowledgeScope } from '@/lib/knowledge/types';
import type {
  listGrantedKnowledgeLibraries,
  listKnowledgeDocuments,
} from '@/lib/server/knowledge-queries';

const counted = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** Everything the agent can draw on: documents, shared libraries, skills and its memory. */
export function AgentKnowledge({
  agentId,
  name,
  documents,
  libraries,
  skills,
  skillIds,
  memories,
  searches,
  storageReady,
  linksReady,
}: {
  agentId: string;
  name: string;
  documents: Awaited<ReturnType<typeof listKnowledgeDocuments>>;
  libraries: Awaited<ReturnType<typeof listGrantedKnowledgeLibraries>>;
  skills: { id: string; title: string; description: string }[];
  skillIds: string[];
  memories: number;
  /** Whether it may search its documents. */
  searches: boolean;
  storageReady: boolean;
  linksReady: boolean;
}) {
  const scope: KnowledgeScope = { kind: 'agent', id: agentId };
  const own = new Set(skillIds);
  const learned = skills.filter(({ id }) => own.has(id)).map(({ title }) => title);
  const reading =
    documents.some(({ status }) => status === 'pending' || status === 'processing') ||
    libraries.some(({ pendingCount }) => pendingCount > 0);
  const skillText = {
    icon: <Wrench size={18} />,
    label: 'Skills',
    value: learned.length ? learned.join(', ') : 'None',
    unset: !learned.length,
  };
  return (
    <>
      <KnowledgeDrop scope={scope} ready={storageReady}>
        <Group
          id="knowledge"
          title="What it knows"
          description={
            storageReady
              ? undefined
              : 'Documents need file storage, which is not set up on this server.'
          }
          action={
            <AddKnowledge
              scope={scope}
              to={`what ${name} knows`}
              ready={storageReady}
              linksReady={linksReady}
            />
          }
        >
          <DocumentRows
            documents={documents}
            href={(documentId) => agentLinks.documentPage(agentId, documentId)}
          />
          {libraries.map((library) => (
            <SettingRow
              key={library.id}
              icon={<Library size={18} />}
              label={library.name}
              value={`Shared library, ${
                library.readyCount === library.documentCount
                  ? counted(library.documentCount, 'document', 'documents')
                  : `${library.readyCount} of ${counted(library.documentCount, 'document', 'documents')} ready`
              }`}
              href={`/knowledge/${library.id}`}
            />
          ))}
          {!libraries.length && (
            <SettingRow
              icon={<Library size={18} />}
              label="Shared libraries"
              value="None"
              unset
              href="/knowledge"
            />
          )}
          {skills.length ? (
            <EditRow
              id="skills"
              {...skillText}
              description="How-to guides it opens when its work calls for one."
              action={saveAgentSkills}
            >
              <input type="hidden" name="agentId" value={agentId} />
              {skills.map(({ id, title, description }) => (
                <CheckField key={id} name="skillId" value={id} checked={own.has(id)}>
                  <span className="check-text">
                    {title}
                    <small>{description}</small>
                  </span>
                </CheckField>
              ))}
            </EditRow>
          ) : (
            <SettingRow {...skillText} href="/skills" />
          )}
          <SettingRow
            icon={<Brain size={18} />}
            label="What it has learned"
            value={memories ? counted(memories, 'thing', 'things') : 'Nothing yet'}
            unset={!memories}
            href={agentLinks.memory(agentId)}
          />
          <SettingSwitch
            action={saveKnowledgeSearchAccess}
            fields={{ agentId }}
            enabled={searches}
            title="Look things up in documents before answering"
          />
        </Group>
      </KnowledgeDrop>
      {(documents.length > 0 || libraries.length > 0) && (
        <KnowledgeCheck
          agentId={agentId}
          name={name}
          revision={JSON.stringify([
            documents.map(({ id, status, updatedAt }) => [id, status, updatedAt]),
            libraries,
          ])}
        />
      )}
      <PendingRunRefresh active={reading} />
    </>
  );
}
