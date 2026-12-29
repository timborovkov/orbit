import 'server-only';

import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { isWebTool } from '@/lib/research';
import { parseWebResearchSeeds } from '@/lib/runtime/research/seeds';
import { firecrawlKeySource } from '@/lib/runtime/research/settings';
import { tregKeySource } from '@/lib/runtime/treg/settings';
import {
  agents,
  firecrawlCredentials,
  knowledgeLibraries,
  tregCredentials,
  webCitations,
  webCrawls,
} from '@/lib/schema';

/** What these runs or sessions looked up on the web. */
export async function getWebResearchActivity(agentId: string, ids: string[]) {
  await requireAdmin();
  const store = db();
  const [crawls, citations, libraries] = ids.length
    ? await Promise.all([
        store
          .select({
            id: webCrawls.id,
            runId: webCrawls.runId,
            sessionId: webCrawls.sessionId,
            seedUrl: webCrawls.seedUrl,
            status: webCrawls.status,
            reason: webCrawls.reason,
            pageLimit: webCrawls.pageLimit,
            depthLimit: webCrawls.depthLimit,
            completedPages: webCrawls.completedPages,
            discoveredPages: webCrawls.discoveredPages,
            creditsUsed: webCrawls.creditsUsed,
          })
          .from(webCrawls)
          .where(
            and(
              eq(webCrawls.agentId, agentId),
              or(inArray(webCrawls.runId, ids), inArray(webCrawls.sessionId, ids)),
            ),
          )
          .orderBy(asc(webCrawls.createdAt)),
        store
          .select({
            id: webCitations.id,
            runId: webCitations.runId,
            sessionId: webCitations.sessionId,
            crawlId: webCitations.crawlId,
            rank: webCitations.rank,
            title: webCitations.title,
            url: webCitations.url,
            tool: webCitations.tool,
            excerpt: webCitations.excerpt,
            importable: sql<boolean>`${webCitations.content} is not null`,
          })
          .from(webCitations)
          .where(
            and(
              eq(webCitations.agentId, agentId),
              or(inArray(webCitations.runId, ids), inArray(webCitations.sessionId, ids)),
            ),
          )
          .orderBy(asc(webCitations.createdAt), asc(webCitations.rank)),
        store
          .select({ id: knowledgeLibraries.id, name: knowledgeLibraries.name })
          .from(knowledgeLibraries)
          .orderBy(asc(knowledgeLibraries.name)),
      ])
    : [[], [], []];
  return { crawls, citations, libraries };
}

export async function getWebResearchAccess(agentId: string) {
  await requireAdmin();
  const [row] = await db()
    .select({
      tools: agents.enabledTools,
      scopes: agents.webCrawlScopes,
      seeds: agents.webResearchSeeds,
      override: firecrawlCredentials.agentId,
      treg: tregCredentials.agentId,
    })
    .from(agents)
    .leftJoin(firecrawlCredentials, eq(firecrawlCredentials.agentId, agents.id))
    .leftJoin(tregCredentials, eq(tregCredentials.agentId, agents.id))
    .where(eq(agents.id, agentId));
  return {
    tools: row?.tools.filter(isWebTool) ?? [],
    scopes: row?.scopes ?? [],
    seeds: parseWebResearchSeeds(row?.seeds),
    keySource: firecrawlKeySource(Boolean(row?.override)),
    /** Treg answers searches and page reads first when it is connected. */
    treg: tregKeySource(Boolean(row?.treg)) !== 'missing',
  };
}
