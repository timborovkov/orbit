import Link from 'next/link';
import { notFound } from 'next/navigation';

import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { ExternalLink } from '@/components/external-link';
import { PageHeading } from '@/components/page-heading';
import { agentLinks } from '@/lib/agent-links';
import { requireAdmin } from '@/lib/auth';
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
  const now = new Date().toISOString();
  const attribution = [source.title, source.author].filter(Boolean).join(' · ');
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <PageHeading
        title={`${evidence.subject} · ${evidence.topic}`}
        description={
          <Clock now={now}>
            <Moment at={evidence.sourceAt.toISOString()} />
          </Clock>
        }
        trail={[{ href: agentLinks.memory(id), label: 'What it has learned' }]}
      />
      <article className="reading-column memory-evidence">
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
        <div className="memory-links">
          <Link className="text-action" href={source.href}>
            {source.linkLabel}
          </Link>
          {evidence.externalSourceHref && (
            <ExternalLink className="text-action" href={evidence.externalSourceHref}>
              View original on {evidence.channelLabel}
            </ExternalLink>
          )}
        </div>
      </article>
    </main>
  );
}
