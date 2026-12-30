import { notFound } from 'next/navigation';

import { z } from 'zod';

import { FollowingList } from '@/app/x-following';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { getAgent } from '@/lib/server/agent-queries';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';

export default async function AgentFollowingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const [view, { connection }] = await Promise.all([getAgent(id), getXReplyConnection(id)]);
  if (!view) notFound();
  return (
    <FollowingList
      agentId={id}
      page={z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1}
      username={connection?.username}
      settings={connection?.following ?? configuredRoutine(view.current.config, followingRoutine)}
    />
  );
}
