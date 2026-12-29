import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { crawlLimits, isWebTool, WEB_CRAWL, WEB_READ, WEB_SEARCH } from '@/lib/research';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { loadFirecrawlConfig } from '@/lib/runtime/research/connection';
import { reserveWebCrawl } from '@/lib/runtime/research/crawls';
import { saveWebCitations, webCitationsForTool } from '@/lib/runtime/research/evidence';
import {
  firecrawlClient,
  FirecrawlError,
  type ResearchPage,
} from '@/lib/runtime/research/firecrawl';
import { parseWebResearchSeeds, webResearchSeedGuidance } from '@/lib/runtime/research/seeds';
import { DEFAULT_FIRECRAWL_ORIGIN } from '@/lib/runtime/research/settings';
import { tregWebClient } from '@/lib/runtime/research/treg';
import { isPublicPage, publicPageUrl } from '@/lib/runtime/research/urls';
import {
  type AuthorizedRun,
  inEvaluation,
  sessionTool,
  type ToolOutcome,
  type ToolSource,
} from '@/lib/runtime/sessions/types';
import { TregNotFoundError } from '@/lib/runtime/treg/client';
import { TregLimitError } from '@/lib/runtime/treg/free-calls';
import {
  finishTregCall,
  reserveTregCall,
  settleTreg,
  SMALL_CALL_MICRO,
} from '@/lib/runtime/treg/usage';
import { webCitations } from '@/lib/schema';

const PAGE_CHARS = 15_000;
const url = z.string().trim().min(1).max(2048);

type WebClient = Pick<ReturnType<typeof firecrawlClient>, 'search' | 'read'>;
type Find = (client: WebClient) => Promise<ResearchPage[] | string>;

/** Undefined when the agent has no Treg key. A failure leaves the work to Firecrawl. */
async function fromTreg(
  { session, intentId, signal }: AuthorizedRun,
  tool: typeof WEB_SEARCH | typeof WEB_READ,
  find: Find,
) {
  const { earlier, held } = await reserveTregCall(session.agentId, intentId, {
    free: true,
    most: SMALL_CALL_MICRO,
  });
  // A crash lost the answer of a call that may have been paid for, so it is not made again.
  if (earlier) return { failure: 'This lookup was interrupted. Try again.' };
  if (!held) return undefined;
  const usage = {
    ceiling: held.ceiling,
    onCost: (charge: string | null, id: string | null) => settleTreg(intentId, charge, id),
  };
  try {
    const found = await find(tregWebClient(held.key, intentId, usage));
    await finishTregCall(
      intentId,
      'completed',
      typeof found === 'string' ? found : found.map(({ url }) => url).join('\n'),
    );
    return { found };
  } catch (error) {
    await finishTregCall(intentId, 'unconfirmed');
    signal.throwIfAborted();
    // Treg says so only when the site itself answers that the page is missing.
    if (tool === WEB_READ && error instanceof TregNotFoundError)
      return { found: 'This page does not exist.' };
    return {
      failure:
        error instanceof TregLimitError ? error.message : 'Treg could not complete this lookup.',
    };
  }
}

async function findOnline(
  run: AuthorizedRun,
  tool: typeof WEB_SEARCH | typeof WEB_READ,
  find: Find,
) {
  const treg = await fromTreg(run, tool, find);
  if (treg?.found) return treg.found;
  const config = await loadFirecrawlConfig(run.session.agentId);
  if (treg?.failure && !config.key && config.origin === DEFAULT_FIRECRAWL_ORIGIN)
    return treg.failure;
  return await find(firecrawlClient(config));
}

/** Fetch once and save the sources. A call repeated after a crash returns what it saved. */
async function lookUp(
  run: AuthorizedRun,
  tool: typeof WEB_SEARCH | typeof WEB_READ,
  find: Find,
): Promise<ToolOutcome> {
  const { session, intentId } = run;
  const owner = { agentId: session.agentId, sessionId: session.id, intentId, tool };
  let saved = await webCitationsForTool(owner);
  if (!saved.length) {
    try {
      const pages = await findOnline(run, tool, find);
      if (typeof pages === 'string') return { result: { error: pages } };
      await db().transaction((tx) => saveWebCitations(tx, owner, pages));
    } catch (error) {
      if (error instanceof FirecrawlError) return { result: { error: error.message } };
      throw error;
    }
    saved = await webCitationsForTool(owner);
  }
  return {
    result: {
      untrustedResults: saved.map(({ citationId, title, url, excerpt, content }) => ({
        sourceId: citationId,
        title,
        url,
        ...(content ? passage(content, 0) : { excerpt }),
      })),
    },
  };
}

function passage(content: string, offset: number) {
  const end = offset + PAGE_CHARS;
  return {
    content: content.slice(offset, end),
    ...(end < content.length && { nextOffset: end }),
  };
}

const search = (guidance: string) =>
  sessionTool({
    name: 'web_search',
    description: `Search the public web with a focused query that reveals nothing private. Name the URLs you rely on.${guidance}`,
    effect: 'read',
    input: z.object({
      query: z.string().trim().min(1).max(500),
      limit: z.int().min(1).max(10).default(5),
    }),
    action: () => ({ type: WEB_SEARCH }),
    execute: ({ query, limit }, run) =>
      lookUp(run, WEB_SEARCH, (client) => client.search(query, limit, run.signal)),
  });

const read = sessionTool({
  name: 'web_read',
  description: 'Read one public web page.',
  effect: 'read',
  input: z.object({ url }),
  action: () => ({ type: WEB_READ }),
  execute: async ({ url }, run) => {
    const target = publicPageUrl(url);
    if (!target || !(await isPublicPage(target, run.signal)))
      return { result: { error: 'Enter a public HTTP(S) page URL.' } };
    return await lookUp(run, WEB_READ, async (client) => {
      const page = await client.read(target, run.signal);
      const final = publicPageUrl(page.url);
      return final && (await isPublicPage(final, run.signal))
        ? [page]
        : 'The page redirected to an unavailable public URL.';
    });
  },
});

const crawl = (guidance: string) =>
  sessionTool({
    name: 'web_crawl',
    description: `Start a bounded crawl of an approved public site or path. It takes minutes: the pages arrive in your inbox, so carry on or sleep.${guidance}`,
    effect: 'read',
    input: z.object({
      url,
      pageLimit: z.int().min(1).max(crawlLimits.maxPages).default(crawlLimits.defaultPages),
      depthLimit: z.int().min(0).max(crawlLimits.maxDepth).default(crawlLimits.defaultDepth),
    }),
    action: ({ url }) => {
      const seed = publicPageUrl(url);
      return seed
        ? { type: WEB_CRAWL, webCrawlUrl: seed.href }
        : { error: 'Enter an approved public HTTP(S) crawl URL.' };
    },
    execute: async ({ url, ...limits }, { session, intentId }) => ({
      result: await db().transaction(async (tx) => {
        await lockApprovalAgent(tx, session.agentId);
        return await reserveWebCrawl(tx, {
          ...limits,
          agentId: session.agentId,
          sessionId: session.id,
          intentId,
          seed: publicPageUrl(url)!,
        });
      }),
    }),
  });

const source = sessionTool({
  name: 'web_source',
  description:
    'Read the saved text of a page from an earlier web_read or crawl, from the given offset.',
  effect: 'internal',
  input: z.object({ sourceId: z.uuid(), offset: z.int().min(0).default(0) }),
  execute: async ({ sourceId, offset }, { session }) => {
    const [saved] = await db()
      .select({ title: webCitations.title, url: webCitations.url, content: webCitations.content })
      .from(webCitations)
      .where(and(eq(webCitations.id, sourceId), eq(webCitations.agentId, session.agentId)));
    if (!saved?.content) return { result: { error: 'There is no saved page with this ID.' } };
    const { content, ...page } = saved;
    return { result: { untrustedResult: { ...page, ...passage(content, offset) } } };
  },
});

export const researchTools: ToolSource = ({ agent, session }) => {
  if (inEvaluation(session)) return [];
  const granted = agent.enabledTools.filter(isWebTool);
  const seeds = webResearchSeedGuidance(parseWebResearchSeeds(agent.webResearchSeeds));
  const guidance = seeds ? `\nGuidance from your administrator:\n${seeds}` : '';
  return [
    ...(granted.includes(WEB_SEARCH) ? [search(guidance)] : []),
    ...(granted.includes(WEB_READ) ? [read] : []),
    ...(granted.includes(WEB_CRAWL) ? [crawl(guidance)] : []),
    ...(granted.length ? [source] : []),
  ];
};
