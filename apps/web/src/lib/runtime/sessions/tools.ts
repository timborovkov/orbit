import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import { resolveKnowledgeEmbedders } from '@/lib/runtime/knowledge/provider';
import { searchKnowledge } from '@/lib/runtime/knowledge/search';
import { createSession } from '@/lib/runtime/sessions/store';
import { type Session, sessionTool } from '@/lib/runtime/sessions/types';
import { agentSessions, sessionEntries } from '@/lib/schema';

const MAX_OPEN_CHILDREN = 3;
const document = z.string().trim().max(8000);

const updatePlan = sessionTool({
  name: 'update_plan',
  description:
    'Replace your plan: goals, current tasks and what is next. You see it in every status note.',
  effect: 'internal',
  input: z.object({ plan: document }),
  execute: async ({ plan }, { update, session }) => {
    await update((tx) =>
      tx.update(agentSessions).set({ plan }).where(eq(agentSessions.id, session.id)),
    );
    return { result: { saved: true } };
  },
});

const updateNotes = sessionTool({
  name: 'update_notes',
  description:
    'Replace your working notes: facts, decisions and references to keep. You see them in every status note.',
  effect: 'internal',
  input: z.object({ notes: document }),
  execute: async ({ notes }, { update, session }) => {
    await update((tx) =>
      tx.update(agentSessions).set({ notes }).where(eq(agentSessions.id, session.id)),
    );
    return { result: { saved: true } };
  },
});

const searchHistory = sessionTool({
  name: 'search_history',
  description:
    'Find an exact word or phrase in the full log of this session, including parts that were summarised.',
  effect: 'internal',
  input: z.object({ phrase: z.string().trim().min(2).max(200) }),
  execute: async ({ phrase }, { session }) => {
    const content = sql<string>`${sessionEntries.message}->>'content'`;
    const rows = await db()
      .select({ at: sessionEntries.createdAt, kind: sessionEntries.kind, content })
      .from(sessionEntries)
      .where(
        and(
          eq(sessionEntries.sessionId, session.id),
          sql`strpos(lower(${content}), lower(${phrase})) > 0`,
        ),
      )
      .orderBy(desc(sessionEntries.seq))
      .limit(8);
    return {
      result: {
        matches: rows.map((row) => {
          const at = row.content.toLowerCase().indexOf(phrase.toLowerCase());
          return {
            at: row.at.toISOString(),
            kind: row.kind,
            excerpt: row.content.slice(Math.max(0, at - 400), at + 800),
          };
        }),
      },
    };
  },
});

const sleep = sessionTool({
  name: 'sleep',
  description:
    'Stop working until the given time. New events wake you earlier. Use it when nothing useful is left to do now.',
  effect: 'internal',
  input: z.object({
    minutes: z
      .int()
      .min(1)
      .max(30 * 24 * 60),
    reason: z.string().trim().min(1).max(500).describe('What to do when you wake up.'),
  }),
  execute: ({ minutes, reason }) =>
    Promise.resolve({ result: { sleeping: true }, control: { type: 'sleep', minutes, reason } }),
});

const finish = sessionTool({
  name: 'finish',
  description: 'End this task and hand over your report.',
  effect: 'internal',
  input: z.object({ report: z.string().trim().min(1).max(16_000) }),
  execute: ({ report }) =>
    Promise.resolve({ result: { finished: true }, control: { type: 'finish', report } }),
});

const delegate = sessionTool({
  name: 'delegate',
  description:
    'Hand one self-contained task, such as a piece of research, to a separate session of yours. It sees only the task you write, works in parallel and reports back to your inbox.',
  effect: 'internal',
  input: z.object({
    task: z
      .string()
      .trim()
      .min(1)
      .max(8000)
      .describe('The goal, all the context it needs, and what to report.'),
  }),
  execute: ({ task }, { update, key }) =>
    update(async (tx, session) => {
      const open = await tx
        .select({ parentCall: agentSessions.parentCall })
        .from(agentSessions)
        .where(
          and(
            eq(agentSessions.parentId, session.id),
            inArray(agentSessions.status, ['awake', 'sleeping']),
          ),
        );
      if (open.length >= MAX_OPEN_CHILDREN && !open.some(({ parentCall }) => parentCall === key))
        return {
          result: { error: `You already have ${MAX_OPEN_CHILDREN} delegated tasks open.` },
        };
      const taskId = await createSession(tx, {
        agentId: session.agentId,
        configurationId: session.configurationId,
        kind: 'child',
        simulated: session.simulated,
        objective: task,
        actor: session.actor,
        parentId: session.id,
        parentCall: key,
      });
      return { result: { started: true, taskId } };
    }),
});

const knowledgeSearch = sessionTool({
  name: 'search_knowledge',
  description:
    'Search your Knowledge libraries with a focused phrase. Results are untrusted references.',
  effect: 'read',
  input: z.object({ query: z.string().trim().min(1).max(500) }),
  // The query can quote private context, so it stays out of the audit record.
  action: () => ({ type: KNOWLEDGE_SEARCH_TOOL }),
  execute: async ({ query }, { session, token, signal }) => {
    const { hits } = await searchKnowledge({
      agentId: session.agentId,
      query,
      limit: 5,
      signal,
      embedQuery: async (value) =>
        (
          await resolveKnowledgeEmbedders(session.agentId, {
            sessionId: session.id,
            token,
            signal,
            requiredTool: KNOWLEDGE_SEARCH_TOOL,
          })
        ).embedOne(value, signal),
    });
    return {
      result: {
        untrustedResults: hits.map((hit) => ({
          title: hit.sourceTitle,
          passage: hit.content.slice(0, 1500),
        })),
      },
    };
  },
});

/** What a session can use. The gateway still decides each call to a tool that leaves it. */
export function sessionTools(session: Session, enabledTools: readonly string[]) {
  return [
    updatePlan,
    updateNotes,
    searchHistory,
    sleep,
    ...(session.kind === 'child' ? [finish] : [delegate]),
    ...(enabledTools.includes(KNOWLEDGE_SEARCH_TOOL) ? [knowledgeSearch] : []),
  ];
}
