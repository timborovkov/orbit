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
/** The account's token with a `fetch` that keeps to the agent's daily X reads. */
export interface XAccess {
  token: string;
  fetch: typeof fetch;
}
async function request(access: XAccess, path: string, signal: AbortSignal, init?: RequestInit) {
  const response = await access.fetch(new URL(path, 'https://api.x.com'), {
    ...init,
    headers: { Authorization: 'Bearer ' + access.token, 'Content-Type': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new XFollowingError(response.status, xRetryAt(response));
  return response.json() as Promise<unknown>;
}
export async function relationshipPage(
  access: XAccess,
  account: string,
  cursor: string | null,
  signal: AbortSignal,
  size: number,
) {
  const query = new URLSearchParams({ max_results: String(size) });
  if (cursor) query.set('pagination_token', cursor);
  const page = list
    .extend({ errors: z.array(z.unknown()).max(0).optional() })
    .parse(
      await request(
        access,
        '/2/users/' + xId.parse(account) + '/following?' + query.toString(),
        signal,
      ),
    );
  if ((page.data?.length ?? 0) !== page.meta.result_count)
    throw new Error('Incomplete X following page.');
  return { users: page.data ?? [], cursor: page.meta.next_token ?? null };
}
export async function resolveFollowingUser(access: XAccess, username: string, signal: AbortSignal) {
  return z
    .object({ data: user })
    .parse(
      await request(
        access,
        '/2/users/by/username/' + handle.parse(username) + '?user.fields=connection_status',
        signal,
      ),
    ).data;
}
export async function writeFollowing(
  access: XAccess,
  account: string,
  target: string,
  follow: boolean,
  signal: AbortSignal,
) {
  const path = '/2/users/' + xId.parse(account) + '/following';
  const raw = await request(
    access,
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

export async function relationshipStatus(
  access: XAccess,
  account: string,
  id: string,
  signal: AbortSignal,
) {
  const { data } = z
    .object({ data: user.extend({ protected: z.boolean().optional() }) })
    .parse(
      await request(
        access,
        '/2/users/' + xId.parse(id) + '?user.fields=connection_status,protected',
        signal,
      ),
    );
  if (data.id !== id) throw new Error('X returned a different account.');
  const flags = data.connection_status;
  // X can leave the flags out. The newest accounts then show whether a recent change took effect.
  const page = flags ? undefined : await relationshipPage(access, account, null, signal, 100);
  const following = flags
    ? flags.includes('following')
    : Boolean(page?.users.some((entry) => entry.id === id));
  // Pending requests to protected accounts do not appear in the following list.
  if (!flags && !following && data.protected !== false)
    throw new Error('X did not confirm the pending relationship state.');
  return {
    username: data.username,
    state: following ? 'following' : flags?.includes('follow_request_sent') ? 'pending' : 'removed',
    /** False when an older relationship could still exist beyond the accounts X listed. */
    certain: following || !page?.cursor,
  } as const;
}

export async function remoteFollowingCount(access: XAccess, account: string, signal: AbortSignal) {
  const result = z
    .object({
      data: z.object({
        id: xId,
        public_metrics: z.object({ following_count: z.number().int().nonnegative() }),
      }),
    })
    .parse(
      await request(
        access,
        '/2/users/' + xId.parse(account) + '?user.fields=public_metrics',
        signal,
      ),
    );
  if (result.data.id !== account) throw new Error('X returned a different account.');
  return result.data.public_metrics.following_count;
}
