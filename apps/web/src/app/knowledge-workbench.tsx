'use client';

import { useState, useTransition } from 'react';

import Link from 'next/link';

import { inspectKnowledge, saveKnowledgeSearchAccess } from '@/actions/knowledge';
import { KnowledgeDocumentsSection } from '@/app/knowledge-documents-section';
import { KnowledgeInspectorPanel } from '@/app/knowledge-inspector-panel';
import type { InspectionHit, KnowledgeDoc, KnowledgeLibraryAccess } from '@/app/knowledge-shared';
import { SettingSwitch } from '@/app/setting-switch';

export function KnowledgeWorkbench({
  agentId,
  documents,
  sharedLibraries,
  storageReady,
  searchEnabled,
}: {
  agentId: string;
  documents: KnowledgeDoc[];
  sharedLibraries: KnowledgeLibraryAccess[];
  storageReady: boolean;
  searchEnabled: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [inspection, setInspection] = useState<{
    library: string;
    query: string;
    hits: InspectionHit[];
    embeddingMode: 'openrouter' | 'stub';
  } | null>(null);
  const library = JSON.stringify([
    documents.map((doc) => [doc.id, doc.status, doc.updatedAt]),
    sharedLibraries,
  ]);

  function inspect() {
    const form = new FormData();
    form.set('agentId', agentId);
    form.set('query', query);
    setError(null);
    setInspection(null);
    startTransition(async () => {
      try {
        const result = await inspectKnowledge(form);
        if ('inspection' in result && result.inspection) {
          setInspection({ library, ...result.inspection });
        } else if (result.error) {
          setError(result.error);
        }
      } catch {
        setError('The search did not work. Try again.');
      }
    });
  }

  return (
    <div className="channel-page knowledge-page">
      <div className="editor-section-heading">
        <h2>Knowledge</h2>
        <p className="muted">
          Documents the agent can look things up in, such as product facts, policies and prices.
        </p>
      </div>
      <div className="setting-list">
        <SettingSwitch
          action={saveKnowledgeSearchAccess}
          fields={{ agentId }}
          enabled={searchEnabled}
          title="Look things up before answering"
          description="Searches the documents and libraries below for every message it handles."
        />
      </div>
      <KnowledgeDocumentsSection
        scope={{ kind: 'agent', id: agentId }}
        documents={documents}
        storageReady={storageReady}
      />
      <section className="access-workbench" aria-labelledby="agent-shared-libraries-title">
        <div className="editor-section-heading">
          <h2 id="agent-shared-libraries-title">Shared libraries</h2>
          <p className="muted">
            Collections several agents use. <Link href="/knowledge">Manage libraries</Link>
          </p>
        </div>
        {sharedLibraries.length ? (
          <ul className="knowledge-list">
            {sharedLibraries.map((item) => (
              <li className="knowledge-row" key={item.id}>
                <Link className="knowledge-source-link" href={`/knowledge/${item.id}`}>
                  {item.name}
                </Link>
                <span className="library-meta">
                  {item.readyCount} of {item.documentCount} ready
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">This agent has no shared libraries.</p>
        )}
      </section>
      <KnowledgeInspectorPanel
        agentId={agentId}
        query={query}
        pending={pending}
        error={error}
        inspection={inspection?.library === library ? inspection : null}
        onQueryChange={setQuery}
        onInspect={inspect}
      />
    </div>
  );
}
