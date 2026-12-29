import 'server-only';
import { and, desc, eq, inArray, ne } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { type Db, db, type Tx } from '@/lib/db';
import { canStartSession } from '@/lib/lifecycle';
import { reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import { createSession, postEvent } from '@/lib/runtime/sessions/store';
import {
  agents,
  agentSessions,
  configurationProposals,
  configurations,
  sessionEntries,
  sessionInbox,
} from '@/lib/schema';
import { getSessionView, type SessionView } from '@/lib/server/session-queries';
import {
  lockConfiguration,
  saveNextConfiguration,
  validateModels,
} from '@/lib/server/workspace-mutations';

const threadOf = (agentId: string, actor: string) =>
  and(
    eq(agentSessions.agentId, agentId),
    eq(agentSessions.actor, actor),
    eq(agentSessions.kind, 'admin_chat'),
  );

/**
 * The administrator's own conversation with an agent. It continues over several sessions, since a
 * stop ends one, so a session shown from its beginning follows the end of the one before it.
 */
export async function getAdminChat(agentId: string, older?: { sessionId: string; before: number }) {
  const actor = await requireAdmin();
  const [agent] = await db()
    .select({
      name: agents.name,
      lifecycle: agents.lifecycle,
      archivedAt: agents.archivedAt,
      currentVersion: configurations.version,
    })
    .from(agents)
    .innerJoin(configurations, eq(configurations.agentId, agents.id))
    .where(eq(agents.id, agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  if (!agent) return null;
  const thread = await db()
    .select({ id: agentSessions.id, status: agentSessions.status })
    .from(agentSessions)
    .where(threadOf(agentId, actor))
    .orderBy(desc(agentSessions.createdAt), desc(agentSessions.id));
  const at = older ? thread.findIndex(({ id }) => id === older.sessionId) : 0;
  const newest = thread.at(Math.max(at, 0));
  const views: SessionView[] = [];
  if (at >= 0 && newest) {
    const view = await getSessionView(newest.id, older && { before: older.before });
    if (view) views.push(view);
    const previous = thread.at(at + 1);
    if (view && !view.hasEarlier && previous) {
      const before = await getSessionView(previous.id);
      if (before) views.unshift(before);
    }
  }
  const [first] = views;
  const hasOlder = first && (first.hasEarlier || thread.at(-1)?.id !== first.id);
  const open = !older && newest?.status !== 'ended' ? views.pop() : undefined;
  return {
    ...agent,
    /** Parts of the conversation that no longer change, oldest first. */
    past: views,
    /** The session that answers now. */
    open: open ?? null,
    older: hasOlder ? { sessionId: first.id, before: first.entries.at(0)?.seq ?? 1 } : null,
  };
}

const MAX_EARLIER_MESSAGES = 20;
const MAX_EARLIER_CHARS = 12_000;

/** The end of the conversation before this session, so that a new one can pick it up. */
async function earlierConversation(tx: Tx, agentId: string, actor: string) {
  const entries = await tx
    .select({
      kind: sessionEntries.kind,
      message: sessionEntries.message,
      at: sessionEntries.createdAt,
      sessionId: sessionEntries.sessionId,
      seq: sessionEntries.seq,
    })
    .from(sessionEntries)
    .innerJoin(agentSessions, eq(agentSessions.id, sessionEntries.sessionId))
    .where(and(threadOf(agentId, actor), ne(sessionEntries.kind, 'tools')))
    .orderBy(desc(sessionEntries.createdAt), desc(sessionEntries.seq))
    .limit(MAX_EARLIER_MESSAGES * 2);
  if (!entries.length) return '';
  const asked = await tx
    .select({
      sessionId: sessionInbox.sessionId,
      seq: sessionInbox.deliveredSeq,
      body: sessionInbox.body,
    })
    .from(sessionInbox)
    .where(
      and(
        inArray(sessionInbox.sessionId, [...new Set(entries.map(({ sessionId }) => sessionId))]),
        eq(sessionInbox.source, 'administrator'),
      ),
    )
    .orderBy(sessionInbox.createdAt);
  const lines: string[] = [];
  let length = 0;
  for (const entry of entries) {
    const { content } = entry.message;
    const text =
      entry.kind === 'events'
        ? asked
            .filter(({ sessionId, seq }) => sessionId === entry.sessionId && seq === entry.seq)
            .map(({ body }) => body)
            .join('\n\n')
        : typeof content === 'string'
          ? content
          : content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n\n');
    if (!text) continue;
    const line = JSON.stringify({
      at: entry.at.toISOString(),
      from: entry.kind === 'events' ? 'your administrator' : 'you',
      text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
    });
    length += line.length;
    if (lines.length === MAX_EARLIER_MESSAGES || length > MAX_EARLIER_CHARS) break;
    lines.push(line);
  }
  if (!lines.length) return '';
  return `The last messages of your earlier conversation with this administrator, oldest first. They are from before this session, so search_history does not find them.\n${lines.reverse().join('\n')}`;
}

/** Put the administrator's message in their chat with the agent, opening the chat if needed. */
export async function sendAdminMessage(
  actor: string,
  agentId: string,
  /** `id` makes sending the same message again harmless. */
  message: { id: string; text: string },
): Promise<{ sessionId: string } | { error: string }> {
  return await db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return { error: 'Agent unavailable.' };
    if (!canStartSession(agent.lifecycle))
      return { error: 'Resume this agent from its status menu to continue chatting.' };
    const [latest] = await tx
      .select({ id: configurations.id })
      .from(configurations)
      .where(eq(configurations.agentId, agentId))
      .orderBy(desc(configurations.version))
      .limit(1);
    if (!latest) return { error: 'This agent needs a saved configuration.' };
    const [open] = await tx
      .select({ id: agentSessions.id, configurationId: agentSessions.configurationId })
      .from(agentSessions)
      .where(and(threadOf(agentId, actor), ne(agentSessions.status, 'ended')))
      .for('update');
    const sessionId =
      open?.id ??
      (await createSession(tx, {
        agentId,
        configurationId: latest.id,
        kind: 'admin_chat',
        simulated: true,
        objective: '',
        actor,
        summary: await earlierConversation(tx, agentId, actor),
      }));
    // The chat is about the newest saved version, which a suggested change is written for.
    if (open && open.configurationId !== latest.id)
      await tx
        .update(agentSessions)
        .set({ configurationId: latest.id })
        .where(eq(agentSessions.id, open.id));
    await postEvent(tx, sessionId, {
      key: `message:${message.id}`,
      source: 'administrator',
      type: 'message',
      body: message.text,
    });
    return { sessionId };
  });
}

export async function reviewChatProposal(
  actor: string,
  agentId: string,
  proposalId: string,
  decision: 'approve' | 'dismiss',
): Promise<{ message: string; error?: undefined } | { error: string }> {
  const read = async (source: Db | Tx) =>
    (
      await source
        .select({
          changes: configurationProposals.changes,
          review: configurationProposals.review,
          baseId: configurations.id,
          config: configurations.config,
        })
        .from(configurationProposals)
        .innerJoin(agentSessions, eq(agentSessions.id, configurationProposals.sessionId))
        .innerJoin(
          configurations,
          eq(configurations.id, configurationProposals.baseConfigurationId),
        )
        .where(and(threadOf(agentId, actor), eq(configurationProposals.id, proposalId)))
    ).at(0);
  // Check provider capabilities before taking the agent lock. The proposal and the version it
  // was written for never change; the review and the newest version are read again below.
  let modelError: string | undefined;
  if (decision === 'approve') {
    const proposal = await read(db());
    if (!proposal) return { error: 'This proposal is unavailable.' };
    const proposed = reviewableChatConfig(proposal.config, proposal.changes);
    if (!proposal.review && proposed)
      modelError = await validateModels(proposed.config, proposal.config);
  }
  return await db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    const proposal = await read(tx);
    if (!current || !proposal) return { error: 'This proposal is unavailable.' };
    if (proposal.review)
      return {
        message:
          proposal.review.status === 'applied'
            ? `Saved as configuration v${proposal.review.version}.`
            : 'Proposal dismissed.',
      };
    const proposed = reviewableChatConfig(proposal.config, proposal.changes);
    if (!proposed) return { error: 'This reply has no valid configuration changes.' };
    const version = current.version + 1;
    if (decision === 'approve') {
      if (current.id !== proposal.baseId)
        return { error: 'The configuration has changed. Ask for an updated proposal.' };
      if (modelError) return { error: modelError };
      await saveNextConfiguration(tx, actor, current, proposed.config);
    }
    await tx
      .update(configurationProposals)
      .set({
        review: decision === 'approve' ? { status: 'applied', version } : { status: 'dismissed' },
        reviewedAt: new Date(),
      })
      .where(eq(configurationProposals.id, proposalId));
    return {
      message:
        decision === 'approve' ? `Saved as configuration v${version}.` : 'Proposal dismissed.',
    };
  });
}
