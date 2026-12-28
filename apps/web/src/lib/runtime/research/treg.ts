import { z } from 'zod';

import type { ResearchPage } from '@/lib/runtime/research/firecrawl';
import { publicPageUrl } from '@/lib/runtime/research/urls';
import { callTregEndpoint, type TregUsage } from '@/lib/runtime/treg/client';

/** What an agent gets of one page. */
const readableChars = 32_000;
type Row = Record<string, unknown>;

function record(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : undefined;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('\n\n');
  const row = record(value);
  return row ? text(row.data ?? row.markdown) : '';
}

function first(row: Row | undefined, names: string[]) {
  for (const name of names) {
    const found = text(row?.[name]);
    if (found) return found;
  }
  return '';
}

/** Treg passes on each provider's own fields, and some keep the page one level down. */
function pageParts(raw: unknown) {
  const row = record(raw);
  return [row, record(row?.data), record(row?.result), record(row?.results)].filter(
    (part) => part !== undefined,
  );
}

const contentFields = [
  'markdown',
  'markdown_content',
  'full_content',
  'raw_content',
  'content',
  'text',
];
const excerptFields = ['snippet', 'description', 'highlight', 'content', 'excerpts', 'snippets'];

function hitOf(raw: unknown) {
  const row = record(raw);
  const url = publicPageUrl(first(row, ['url', 'link', 'pageUrl']))?.href;
  return url ? { row, url } : undefined;
}

export function tregWebClient(
  key: string,
  intentId: string,
  usage: TregUsage,
  fetchRequest: typeof fetch = fetch,
) {
  const call = async (endpoint: string, body: Row, signal: AbortSignal) =>
    JSON.parse(
      await callTregEndpoint(endpoint, body, key, intentId, signal, fetchRequest, usage),
    ) as unknown;
  return {
    async search(query: string, limit: number, signal: AbortSignal): Promise<ResearchPage[]> {
      const { results } = z
        .object({ results: z.array(z.unknown()) })
        .parse(await call('treg.web.search', { q: query, limit }, signal));
      const hits = results.flatMap((raw) => hitOf(raw) ?? []);
      if (results.length && !hits.length) throw new Error('Treg returned no usable results.');
      // Some providers return more than they were asked for.
      return hits.slice(0, limit).map(({ row, url }, index) => ({
        url,
        title: (first(row, ['title', 'name']) || url).slice(0, 300),
        excerpt: first(row, excerptFields).slice(0, 600),
        rank: index + 1,
      }));
    },
    async read(url: URL, signal: AbortSignal): Promise<ResearchPage> {
      const { pages } = z
        .object({ pages: z.array(z.unknown()) })
        .parse(await call('treg.web.extract', { url: url.href }, signal));
      const parts = pageParts(pages[0]);
      const about = parts.flatMap((part) => [
        part,
        ...[record(part.metadata), record(part.page_metadata)].filter((meta) => meta !== undefined),
      ]);
      const pick = (from: Row[], names: string[]) =>
        from.map((part) => first(part, names)).find(Boolean);
      const status = about.map((part) => part.statusCode ?? part.status_code).find(Boolean);
      const content = pick(parts, contentFields)?.slice(0, readableChars);
      if (!content || Number(status) >= 400) throw new Error('Treg returned no readable page.');
      // Not every provider says where a redirect ended. Then the source is the page asked for.
      const final = pick(about, ['final_url', 'url', 'link', 'sourceURL']) ?? url.href;
      return {
        url: final,
        title: (pick(about, ['title']) ?? final).slice(0, 300),
        excerpt: content.slice(0, 600),
        content,
        rank: 1,
      };
    },
  };
}
