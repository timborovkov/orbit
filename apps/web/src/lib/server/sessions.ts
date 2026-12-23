import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, gt, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { db } from '@/lib/db';
import { canStartSession, lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';
import { requirePrincipalScope } from '@/lib/principal';
import { createSession, endSession, postEvent } from '@/lib/runtime/sessions/store';
import {
  agents,
  agentSessions,
  audit,
  configurations,
  sessionEntries,
  type SessionEventSource,
  sessionInbox,
} from '@/lib/schema';

type TestInput = {
  text: string;
  from: Extract<SessionEventSource, 'administrator' | 'external'>;
  /** Makes sending the same message again harmless. */
  id?: string;
};

const toEvent = ({ text, from, id = randomUUID() }: TestInput) => ({
  key: `test:${id}`,
  source: from,
  type: from === 'administrator' ? 'message' : 'test.event',
  body: text,
});

const parents = alias(agentSessions, 'parent_session');

const inactive = (lifecycle: LifecycleState) => ({
  error: `The agent is ${lifecycleLabels[lifecycle].toLowerCase()}. Resume it to run a session.`,
});

/** Start an isolated session of one configuration version. It never writes outside Orbit. */
export async function startTestSession(
  actor: string,
  agentId: string,
  configurationId: string,
  input: TestInput,
) {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return { error: 'Agent not found.' };
    const event = toEvent(input);
    // The agent's lock makes a repeat wait for the try that its first sending started.
    const [started] = await tx
      .select({ sessionId: agentSessions.id })
      .from(sessionInbox)
      .innerJoin(agentSessions, eq(agentSessions.id, sessionInbox.sessionId))
      .where(
        and(
          eq(agentSessions.agentId, agentId),
          eq(agentSessions.kind, 'playground'),
          eq(sessionInbox.key, event.key),
        ),
      )
      .limit(1);
    if (started) return started;
    if (!canStartSession(agent.lifecycle)) return inactive(agent.lifecycle);
    const [configuration] = await tx
      .select({ id: configurations.id })
      .from(configurations)
      .where(and(eq(configurations.id, configurationId), eq(configurations.agentId, agentId)));
    if (!configuration) return { error: 'Configuration version not found.' };
    const sessionId = await createSession(tx, {
      agentId,
      configurationId,
      kind: 'playground',
      simulated: true,
      objective: '',
      actor,
    });
    await postEvent(tx, sessionId, event);
    await tx.insert(audit).values({ actor, action: `Started a test session for ${agent.name}` });
    return { sessionId };
  });
}

export async function messageTestSession(
  agentId: string,
  sessionId: string,
  input: TestInput,
): Promise<{ message: string } | { error: string }> {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    const [[agent], [session]] = await Promise.all([
      tx.select().from(agents).where(eq(agents.id, agentId)).for('update'),
      tx
        .select({ id: agentSessions.id })
        .from(agentSessions)
        .where(
          and(
            eq(agentSessions.id, sessionId),
            eq(agentSessions.agentId, agentId),
            eq(agentSessions.kind, 'playground'),
          ),
        ),
    ]);
    if (!agent || !session) return { error: 'Session not found.' };
    if (!canStartSession(agent.lifecycle)) return inactive(agent.lifecycle);
    return (await postEvent(tx, sessionId, toEvent(input))) === 'ended'
      ? { error: 'This session has ended. Start a new one.' }
      : { message: 'Delivered to the session.' };
  });
}

/** End a try, so that it does not wake up again for something nobody follows any more. */
export async function stopTestSession(agentId: string, sessionId: string) {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for('key share');
    const [session] = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.id, sessionId),
          eq(agentSessions.agentId, agentId),
          eq(agentSessions.kind, 'playground'),
        ),
      );
    if (!session) return false;
    await endSession(tx, sessionId);
    return true;
  });
}

/** A test session, or a task that one delegated. */
export async function getTestSession(agentId: string, sessionId: string, afterEntry: number) {
  const [found] = await db()
    .select({ session: agentSessions })
    .from(agentSessions)
    .leftJoin(parents, eq(parents.id, agentSessions.parentId))
    .where(
      and(
        eq(agentSessions.id, sessionId),
        eq(agentSessions.agentId, agentId),
        or(eq(agentSessions.kind, 'playground'), eq(parents.kind, 'playground')),
      ),
    );
  if (!found) return null;
  const { session } = found;
  const [entries, tasks] = await Promise.all([
    db()
      .select()
      .from(sessionEntries)
      .where(and(eq(sessionEntries.sessionId, sessionId), gt(sessionEntries.seq, afterEntry)))
      .orderBy(asc(sessionEntries.seq))
      .limit(50),
    db()
      .select({
        id: agentSessions.id,
        status: agentSessions.status,
        objective: agentSessions.objective,
      })
      .from(agentSessions)
      .where(eq(agentSessions.parentId, sessionId))
      .orderBy(desc(agentSessions.createdAt))
      .limit(20),
  ]);
  return { session, entries, tasks };
}
