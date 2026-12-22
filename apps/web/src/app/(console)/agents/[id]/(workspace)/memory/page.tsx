import { notFound } from 'next/navigation';

import { z } from 'zod';

import { MemoryWorkbench } from '@/app/memory-workbench';
import { getAgent } from '@/lib/server/agent-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';

export default async function AgentMemoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string }>;
}) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const page = z.coerce.number().int().min(1).max(100_000).safeParse(search.page).data ?? 1;
  const [view, memory] = await Promise.all([getAgent(id), listAgentMemories(id, page)]);
  if (!view) notFound();
  const { agent } = view;
  const today = new Date().toISOString().slice(0, 10);
  return (
    <MemoryWorkbench
      agentId={id}
      rows={memory.rows}
      page={page}
      hasMore={memory.hasMore}
      today={today}
      retention={{
        factDays: agent.memoryFactRetentionDays,
        noteDays: agent.memoryNoteRetentionDays,
        outcomeDays: agent.memoryOutcomeRetentionDays,
        intervalDays: agent.memoryMaintenanceIntervalDays,
      }}
    />
  );
}
