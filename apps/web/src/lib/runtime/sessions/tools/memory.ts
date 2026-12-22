import { z } from 'zod';

import { db } from '@/lib/db';
import { resolveKnowledgeEmbedders } from '@/lib/runtime/knowledge/provider';
import { correctMemory, forgetMemory, saveMemory } from '@/lib/runtime/memory/agent';
import { searchMemories } from '@/lib/runtime/memory/search';
import {
  HISTORY_SEARCH,
  MEMORY_CAPTURE,
  MEMORY_SEARCH,
  memoryCandidate,
  memoryDate,
  memoryFact,
  personMemoryFields,
} from '@/lib/runtime/memory/types';
import { searchConversations } from '@/lib/runtime/people/conversations';
import { resolvePerson } from '@/lib/runtime/people/resolve';
import {
  inEvaluation,
  type Session,
  sessionTool,
  type ToolSource,
} from '@/lib/runtime/sessions/types';

const query = z.string().trim().max(500).optional();
const person = z
  .uuid()
  .optional()
  .describe('A People ID, or the ID of any message or post this person sent you.');
const unknownPerson = { result: { error: 'You have had no contact with a person with this ID.' } };
const nothingAsked = { error: 'Give a query, a person, or both.' };

/** What an evaluation may read instead of live memory. Null outside evaluations. */
const snapshotOf = (session: Session) =>
  inEvaluation(session) ? (session.memorySnapshot ?? []) : null;

const search = sessionTool({
  name: 'search_memory',
  description:
    'Search your durable memory: what you, or earlier versions of you, chose to remember about companies, projects, people and commitments. It outlives this session. Give a person to see what you know about them, including their company and job title.',
  effect: 'read',
  input: z.object({ query, person }),
  // Queries stay out of the audit record: they can quote private context.
  action: ({ query, person }) => (query || person ? { type: MEMORY_SEARCH } : nothingAsked),
  execute: async ({ query, person }, { session, token, signal }) => {
    const { agentId } = session;
    const snapshot = snapshotOf(session);
    if (snapshot) return { result: { untrustedResults: snapshot } };
    const personId = person && (await resolvePerson(db(), agentId, person));
    if (person && !personId) return unknownPerson;
    const found = await searchMemories({
      agentId,
      query,
      personId: personId ?? undefined,
      embedQuery: async (value) => {
        const limit = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
        const provider = await resolveKnowledgeEmbedders(agentId, {
          sessionId: session.id,
          token,
          signal: limit,
        });
        return await provider.embedOne(value, limit);
      },
    });
    signal.throwIfAborted();
    return {
      result: {
        untrustedResults: found.map(({ revision: _revision, note, ...memory }) => ({
          ...memory,
          ...(note && { noteKind: note.kind }),
        })),
      },
    };
  },
});

const saveInput = z.object({
  kind: z
    .enum(['company', 'project', 'fact', 'observation', 'commitment', 'person'])
    .describe('`person` is only for the company or job title that people state about themselves.'),
  subject: z.string().optional().describe('Who or what it is about. Not for `person`.'),
  topic: z.string().optional().describe('A short label, such as "Pricing". Not for `person`.'),
  fact: z.string().optional().describe('One self-contained statement. Not for `person`.'),
  field: z.enum(personMemoryFields).optional().describe('For `person`.'),
  value: z.string().optional().describe('For `person`, exactly as they wrote it.'),
  source: z
    .uuid()
    .optional()
    .describe('The ID of the message or post you learned it from. Required for `person`.'),
  quote: z.string().optional().describe('With a source: the exact words that support it.'),
  expiresOn: memoryDate.nullish(),
  reviewOn: memoryDate.nullish(),
});

function candidateFrom(input: z.infer<typeof saveInput>) {
  const { kind, subject, topic, fact, field, value, expiresOn, reviewOn } = input;
  if (kind === 'person' && !input.source)
    return { error: 'A fact about a person needs the message in which they say it.' };
  if (input.source && !input.quote) return { error: 'Quote the words in the source.' };
  const evidence = { quote: input.quote ?? fact?.slice(0, 400), expiresOn, reviewOn };
  const parsed = memoryCandidate.safeParse(
    kind === 'person'
      ? { subjectKind: kind, personFact: { field, value }, ...evidence }
      : kind === 'company' || kind === 'project'
        ? { subjectKind: kind, subject, topic, fact, ...evidence }
        : { subjectKind: 'note', subject, topic, note: { kind, text: fact }, ...evidence },
  );
  return parsed.success
    ? { candidate: parsed.data }
    : {
        error: `Not saved. ${parsed.error.issues
          .slice(0, 3)
          .map(({ path, message }) => `${path.join('.')}: ${message}`)
          .join(' ')}`,
      };
}

const save = sessionTool({
  name: 'save_memory',
  description:
    'Remember one thing beyond this session, such as a decision, a commitment or a fact about a company. The same subject and topic replaces what you saved before. Credentials, consent and settings cannot be saved.',
  effect: 'write',
  input: saveInput,
  action: (input) => {
    const { error } = candidateFrom(input);
    return error ? { error } : { type: MEMORY_CAPTURE };
  },
  execute: async (input, { update }) => {
    const { candidate } = candidateFrom(input);
    return {
      result: await update((tx, session) => saveMemory(tx, session, candidate!, input.source)),
    };
  },
});

const correct = sessionTool({
  name: 'correct_memory',
  description: 'Reword one of your memories, or change when it expires or is due for review.',
  effect: 'write',
  input: z.object({
    id: z.uuid(),
    fact: memoryFact.optional(),
    expiresOn: memoryDate.nullish(),
    reviewOn: memoryDate.nullish(),
  }),
  action: () => ({ type: MEMORY_CAPTURE }),
  execute: async ({ id, ...change }, { update, session }) => ({
    result: await update((tx) => correctMemory(tx, session.agentId, id, change)),
  }),
});

const forget = sessionTool({
  name: 'forget_memory',
  description: 'Delete one of your memories because it is wrong or no longer useful.',
  effect: 'write',
  input: z.object({ id: z.uuid() }),
  action: () => ({ type: MEMORY_CAPTURE }),
  execute: async ({ id }, { update, session }) => ({
    result: await update((tx) => forgetMemory(tx, session.agentId, id)),
  }),
});

const conversations = sessionTool({
  name: 'search_conversations',
  description:
    'Search what was said between you and others on every channel, from any time: messages and posts you received, what you sent, and drafts an administrator rejected. search_history covers only the log of this session.',
  effect: 'read',
  input: z.object({ query, person }),
  action: ({ query, person }) => (query || person ? { type: HISTORY_SEARCH } : nothingAsked),
  execute: async ({ query, person }, { session }) => {
    const personId = person && (await resolvePerson(db(), session.agentId, person));
    if (person && !personId) return unknownPerson;
    return {
      result: {
        untrustedResults: await searchConversations(session.agentId, {
          query,
          personId: personId ?? undefined,
        }),
      },
    };
  },
});

export const memoryTools: ToolSource = ({ session }) => [
  search,
  save,
  correct,
  forget,
  // An evaluation sees its case and the snapshot, not what happened since.
  ...(snapshotOf(session) ? [] : [conversations]),
];
