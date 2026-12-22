import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { ExternalLink } from '@/components/external-link';
import { PageHeading } from '@/components/page-heading';
import { agentLinks } from '@/lib/agent-links';
import { requireAdmin } from '@/lib/auth';
import { formatUtcTimestamp } from '@/lib/format';
import { getAgentMemoryEvidence } from '@/lib/server/memory-queries';

export default async function MemoryEvidence({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; memoryId: string }>;
  searchParams: Promise<{ revision?: string }>;
}) {
  await requireAdmin();
  const { id, memoryId } = await params;
  const revision = (await searchParams).revision;
  const key = z.tuple([z.uuid(), z.uuid(), z.uuid()]).safeParse([id, memoryId, revision]);
  if (!key.success) notFound();
  const evidence = await getAgentMemoryEvidence(...key.data);
  if (!evidence) notFound();
  const { source } = evidence;
  const attribution = [source.title, source.author].filter(Boolean).join(' · ');
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <PageHeading
        title={`${evidence.subject} · ${evidence.topic}`}
        description={formatUtcTimestamp(evidence.sourceAt)}
        trail={[{ href: agentLinks.memory(id), label: 'Memory' }]}
      />
      <article className="memory-evidence">
        <section aria-labelledby="memory-quote-heading">
          <h2 id="memory-quote-heading">
            {evidence.correctedBy ? 'Originally learned from' : 'Supporting quote'}
          </h2>
          <blockquote className="preserve-text">{evidence.quote}</blockquote>
        </section>
        <section aria-labelledby="memory-source-heading">
          <h2 id="memory-source-heading">{source.label}</h2>
          {attribution && <p className="preserve-text">{attribution}</p>}
          <p className="preserve-text">{source.body}</p>
        </section>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <Link className="memory-link" href={source.href}>
            {source.linkLabel}
          </Link>
          {evidence.externalSourceHref && (
            <ExternalLink className="memory-link" href={evidence.externalSourceHref}>
              View original on {evidence.channelLabel}
            </ExternalLink>
          )}
        </div>
      </article>
    </main>
  );
}
