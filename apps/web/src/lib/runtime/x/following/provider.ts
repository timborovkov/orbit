import { z } from 'zod';

import { handle } from '@/lib/runtime/x/following/settings';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';

export const xId = z.string().regex(/^\d{1,20}$/);
const user = z.object({
  id: xId,
  username: handle,
  connection_status: z.array(z.string()).optional(),
});
const list = z.object({
  data: z.array(user).optional(),
  meta: z.object({
    result_count: z.number().int().nonnegative(),
    next_token: z.string().min(1).optional(),
  }),
});
export class XFollowingError extends Error {
  constructor(
    readonly status: number,
    readonly retryAt?: Date,
  ) {
    super('X following request failed.');
  }
}
async function request(token: string, path: string, signal: AbortSignal, init?: RequestInit) {
  const response = await fetch(new URL(path, 'https://api.x.com'), {
    ...init,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new XFollowingError(response.status, xRetryAt(response));
  return response.json() as Promise<unknown>;
}
export async function relationshipPage(
  token: string,
  account: string,
  cursor: string | null,
  signal: AbortSignal,
  relation: 'following' | 'followers',
) {
  const query = new URLSearchParams({ max_results: '1000' });
  if (cursor) query.set('pagination_token', cursor);
  const page = list
    .extend({ errors: z.array(z.unknown()).max(0).optional() })
    .parse(
      await request(
        token,
        '/2/users/' + xId.parse(account) + '/' + relation + '?' + query.toString(),
        signal,
      ),
    );
  if ((page.data?.length ?? 0) !== page.meta.result_count)
    throw new Error('Incomplete X following page.');
  return { users: page.data ?? [], cursor: page.meta.next_token ?? null };
}
export async function resolveFollowingUser(token: string, username: string, signal: AbortSignal) {
  return z
    .object({ data: user })
    .parse(
      await request(
        token,
        '/2/users/by/username/' + handle.parse(username) + '?user.fields=connection_status',
        signal,
      ),
    ).data;
}
export async function writeFollowing(
  token: string,
  account: string,
  target: string,
  follow: boolean,
  signal: AbortSignal,
) {
  const path = '/2/users/' + xId.parse(account) + '/following';
  const raw = await request(
    token,
    follow ? path : path + '/' + xId.parse(target),
    signal,
    follow
      ? { method: 'POST', body: JSON.stringify({ target_user_id: xId.parse(target) }) }
      : { method: 'DELETE' },
  );
  const { data } = z
    .object({ data: z.object({ following: z.boolean(), pending_follow: z.boolean().optional() }) })
    .parse(raw);
  if (
    (follow && !data.following && !data.pending_follow) ||
    (!follow && (data.following || data.pending_follow))
  )
    throw new Error('X did not confirm the requested relationship.');
  return data.following ? 'following' : data.pending_follow ? 'pending' : 'removed';
}

export async function listContains(
  token: string,
  account: string,
  target: string,
  relation: 'following' | 'followers',
  signal: AbortSignal,
) {
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const page = await relationshipPage(token, account, cursor, signal, relation);
    if (page.users.some((entry) => entry.id === target)) return true;
    cursor = page.cursor;
    if (cursor && seen.has(cursor)) throw new Error('Incomplete X relationship pagination.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return false;
}

export async function relationshipStatus(
  token: string,
  account: string,
  id: string,
  signal: AbortSignal,
  checkFollower = false,
) {
  const { data } = z
    .object({ data: user.extend({ protected: z.boolean().optional() }) })
    .parse(
      await request(
        token,
        '/2/users/' + xId.parse(id) + '?user.fields=connection_status,protected',
        signal,
      ),
    );
  if (data.id !== id) throw new Error('X returned a different account.');
  const flags = data.connection_status;
  const following = flags
    ? flags.includes('following')
    : await listContains(token, account, id, 'following', signal);
  // Pending requests to protected accounts do not appear in the following list.
  if (!flags && !following && data.protected !== false)
    throw new Error('X did not confirm the pending relationship state.');
  return {
    username: data.username,
    followsAgent: flags
      ? flags.includes('followed_by')
      : checkFollower && (await listContains(token, account, id, 'followers', signal)),
    state: following ? 'following' : flags?.includes('follow_request_sent') ? 'pending' : 'removed',
  } as const;
}

export async function remoteFollowingCount(token: string, account: string, signal: AbortSignal) {
  const result = z
    .object({
      data: z.object({
        id: xId,
        public_metrics: z.object({ following_count: z.number().int().nonnegative() }),
      }),
    })
    .parse(
      await request(
        token,
        '/2/users/' + xId.parse(account) + '?user.fields=public_metrics',
        signal,
      ),
    );
  if (result.data.id !== account) throw new Error('X returned a different account.');
  return result.data.public_metrics.following_count;
}
