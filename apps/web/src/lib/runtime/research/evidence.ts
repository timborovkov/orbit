import { and, asc, eq } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import type { WebTool } from '@/lib/research';
import type { ResearchPage } from '@/lib/runtime/research/firecrawl';
import { webCitations } from '@/lib/schema';

interface EvidenceOwner {
  agentId: string;
  /** Exactly one of these did the reading. */
  runId?: string | null;
  sessionId?: string | null;
  intentId: string;
  tool: WebTool;
  crawlId?: string;
}

export async function saveWebCitations(
  tx: Tx,
  owner: EvidenceOwner,
  pages: ResearchPage[],
  pageLimit?: number,
) {
  if (!pages.length) return;
  // PostgreSQL text cannot hold NUL, which text taken from a PDF can contain.
  const clean = (value: string) => value.replaceAll('\0', '');
  const found = pages.map((page) => ({
    ...page,
    title: clean(page.title),
    excerpt: clean(page.excerpt),
    content: page.content && clean(page.content),
  }));
  let additions = found;
  if (pageLimit !== undefined) {
    additions = [];
    // The crawl worker holds the crawl lock. Count unique pages across all of its polls.
    const saved = await tx
      .select({ url: webCitations.url })
      .from(webCitations)
      .where(eq(webCitations.intentId, owner.intentId));
    const seen = new Set(saved.map(({ url }) => url));
    for (const page of found) {
      if (seen.size >= pageLimit) break;
      if (seen.has(page.url)) continue;
      seen.add(page.url);
      additions.push(page);
    }
  }
  if (!additions.length) return;
  await tx
    .insert(webCitations)
    .values(additions.map((page) => ({ ...owner, ...page })))
    .onConflictDoNothing({ target: [webCitations.intentId, webCitations.url] });
}

export async function webCitationsForTool(owner: Pick<EvidenceOwner, 'agentId' | 'intentId'>) {
  return db()
    .select({
      citationId: webCitations.id,
      rank: webCitations.rank,
      url: webCitations.url,
      title: webCitations.title,
      excerpt: webCitations.excerpt,
      content: webCitations.content,
    })
    .from(webCitations)
    .where(and(eq(webCitations.agentId, owner.agentId), eq(webCitations.intentId, owner.intentId)))
    .orderBy(asc(webCitations.rank));
}
