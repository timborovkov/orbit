import { agentSessions, sessionEntries, sessionInbox } from '@/lib/schema';
import type { SeedContext } from '@/lib/seed/types';

/** A finished exchange: one event and the agent's answer to it. */
export async function seedConversation(
  tx: SeedContext['tx'],
  session: Omit<typeof agentSessions.$inferInsert, 'id' | 'simulated' | 'nextSeq'> & { id: string },
  event: Pick<typeof sessionInbox.$inferInsert, 'key' | 'source' | 'type' | 'body'>,
  answer: string,
) {
  const { id, configurationId, createdAt } = session;
  const [created] = await tx
    .insert(agentSessions)
    .values({ simulated: true, nextSeq: 3, updatedAt: createdAt, ...session })
    .onConflictDoNothing()
    .returning({ id: agentSessions.id });
  if (!created) return;
  await tx.insert(sessionInbox).values({ ...event, sessionId: id, deliveredSeq: 1, createdAt });
  await tx.insert(sessionEntries).values([
    {
      sessionId: id,
      seq: 1,
      kind: 'events',
      message: { role: 'user', content: event.body },
      configurationId,
      createdAt,
    },
    {
      sessionId: id,
      seq: 2,
      kind: 'assistant',
      message: { role: 'assistant', content: answer },
      configurationId,
      createdAt,
    },
  ]);
}
