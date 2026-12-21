import { z } from 'zod';

import { xPostId } from '@/lib/runtime/x/reply-input';
import type { XSearchPost } from '@/lib/runtime/x/types';

export const xThreadPost = z.object({
  id: xPostId,
  author_id: xPostId,
  conversation_id: xPostId,
  created_at: z.iso.datetime({ offset: true }),
  text: z.string().min(1).max(16000),
});

const contextSchema = z.object({
  notes: z.array(z.string().max(160)).max(4),
  posts: z
    .array(
      z.object({
        id: xPostId,
        role: z.enum(['Root and parent', 'Root', 'Parent', 'Conversation', 'Quoted original']),
        author: z.string().max(40),
        text: z.string().max(1000),
      }),
    )
    .max(6),
});
export type XThreadContext = z.infer<typeof contextSchema>;

export function readXThreadContext(raw: unknown) {
  const parsed = contextSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function quotedOriginalContext(
  references: { type?: string; id?: string }[] | undefined,
  expanded: unknown[] | undefined,
): XThreadContext | undefined {
  const id = references?.find((ref) => ref.type === 'quoted')?.id;
  if (!id || !xPostId.safeParse(id).success) return;
  for (const raw of expanded ?? []) {
    const original = xThreadPost.safeParse(raw).data;
    if (original?.id === id)
      return {
        posts: [
          {
            id,
            role: 'Quoted original',
            author: original.author_id,
            text: original.text.slice(0, 1000),
          },
        ],
        notes: [],
      };
  }
  return { posts: [], notes: ['Quoted original unavailable (post ' + id + ').'] };
}

const pageSchema = z.object({
  data: z.array(z.unknown()).optional(),
  meta: z.object({ next_token: z.string().optional() }).optional(),
  errors: z.array(z.unknown()).optional(),
});

/** Read-only evidence. Neither endpoint passes through channel ingestion. */
export async function fetchXThreadContext(
  post: XSearchPost,
  token: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  /** Called with the posts each read returned; X bills each one. */
  onReads?: (count: number) => void,
): Promise<XThreadContext> {
  const refs = z
    .array(z.object({ type: z.string(), id: xPostId }))
    .safeParse(post.raw.referenced_tweets);
  const parent = refs.data?.find((ref) => ref.type === 'replied_to')?.id;
  const root = xPostId.safeParse(post.conversationId).data;
  const ids = [
    ...new Set([root, parent].filter((id): id is string => Boolean(id && id !== post.id))),
  ];
  async function read(path: string, params: Record<string, string>) {
    const url = new URL(path, 'https://api.x.com');
    url.search = new URLSearchParams({
      ...params,
      'tweet.fields': 'author_id,conversation_id,created_at',
    }).toString();
    try {
      const res = await fetchImpl(url, {
        headers: { Authorization: `Bearer ${token}` },
        redirect: 'error',
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
          : AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const page = pageSchema.safeParse(await res.json()).data;
        onReads?.(page?.data?.length ?? 0);
        return page;
      }
    } catch {
      signal?.throwIfAborted();
    }
  }
  const [ancestors, conversation] = await Promise.all([
    ids.length ? read('/2/tweets', { ids: ids.join(',') }) : undefined,
    root
      ? read('/2/tweets/search/recent', {
          query: `conversation_id:${root}`,
          until_id: post.id,
          max_results: '10',
        })
      : undefined,
  ]);
  const evidence = new Map<string, XThreadContext['posts'][number]>();
  let omitted = false;
  for (const raw of [...(ancestors?.data ?? []), ...(conversation?.data ?? [])]) {
    const item = xThreadPost.safeParse(raw).data;
    if (
      !item ||
      item.id === post.id ||
      (root ? item.conversation_id !== root : item.id !== parent) ||
      (post.createdAt && Date.parse(item.created_at) > Date.parse(post.createdAt))
    ) {
      omitted = true;
      continue;
    }
    // Recent search cannot enumerate the part of a conversation older than a week.
    if (item.id === root && Date.parse(item.created_at) < Date.now() - 7 * 86_400_000)
      omitted = true;
    evidence.set(item.id, {
      id: item.id,
      author: item.author_id,
      text: item.text.slice(0, 1000),
      role:
        item.id === root
          ? root === parent
            ? 'Root and parent'
            : 'Root'
          : item.id === parent
            ? 'Parent'
            : 'Conversation',
    });
  }
  const notes: string[] = [];
  if (!parent || !evidence.has(parent)) notes.push('Direct parent unavailable.');
  if (!root || !evidence.has(root)) notes.push('Root post unavailable.');
  if (!conversation) notes.push('Conversation search unavailable.');
  else if (
    omitted ||
    conversation.meta?.next_token ||
    conversation.errors?.length ||
    evidence.size > 6
  )
    notes.push('Only part of the accessible conversation is shown.');
  const ordered = [...new Set([...ids, ...evidence.keys()])];
  return { notes, posts: ordered.flatMap((id) => evidence.get(id) ?? []).slice(0, 6) };
}
