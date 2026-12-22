import { notFound } from 'next/navigation';

import { z } from 'zod';

import { MissionLog } from '@/app/mission-log';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { getAgent } from '@/lib/server/agent-queries';
import { getMissionView } from '@/lib/server/session-queries';

export default async function AgentActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ before?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const before = z.coerce.number().int().positive().safeParse(search.before).data;
  const [view, mission] = await Promise.all([getAgent(id), getMissionView(id, { before })]);
  if (!view) notFound();
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <MissionLog agentId={id} agentName={view.agent.name} mission={mission} before={before} />
      <OpenTarget />
    </Clock>
  );
}
