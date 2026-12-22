import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { listMigrationFiles } from '@orbit/migrate';
import postgres from 'postgres';

import { knowledgeSourceSchema } from '@/app/knowledge-shared';
import { type AgentBudgets, budgetDefaults } from '@/lib/budgets';
import { closeDb } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL } from '@/lib/knowledge/types';
import {
  knowledgeEmbeddingModelId,
  openRouterEmbedders,
  stubEmbedders,
} from '@/lib/runtime/knowledge/embed';
import {
  finalizeFailedKnowledgeJob,
  processKnowledgeDocument,
} from '@/lib/runtime/knowledge/process';
import { resolveKnowledgeEmbedders } from '@/lib/runtime/knowledge/provider';
import { searchKnowledge } from '@/lib/runtime/knowledge/search';
import { groundedAnswerFromResult, type SimulationResult } from '@/lib/runtime/simulation';
import { deleteObject, putObject } from '@/lib/storage/objects';

import './shim-server-only';
import { insertKnowledgeLibrary, setKnowledgeLibraryGrant } from '@/lib/server/knowledge-mutations';

import { act, mission, openSession } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.OPENROUTER_API_KEY ??= 'test-only-key';
process.env.S3_ENDPOINT ??= 'http://localhost:9000';
process.env.S3_REGION ??= 'us-east-1';
process.env.S3_BUCKET ??= 'orbit-test';
process.env.S3_ACCESS_KEY_ID ??= 'orbit_local';
process.env.S3_SECRET_ACCESS_KEY ??= 'orbit_local_storage_only';

const sql = postgres(databaseUrl, { onnotice: () => {} });
const ids: string[] = [];
const objectKeys: string[] = [];
const libraryIds: string[] = [];
const stub = stubEmbedders();
const uncapped = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };

afterAll(async () => {
  try {
    await Promise.all(objectKeys.map(deleteObject));
    for (const id of libraryIds) {
      await sql`DELETE FROM jobs WHERE payload->>'libraryId'=${id}`;
      await sql`DELETE FROM knowledge_documents WHERE library_id=${id}`;
      await sql`DELETE FROM knowledge_libraries WHERE id=${id}`;
      await sql`DELETE FROM audit WHERE action LIKE ${`%${id}%`}`;
    }
    for (const id of ids) {
      await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
      await sql`DELETE FROM action_intents WHERE agent_id=${id}`;
      await sql`DELETE FROM usage_counters WHERE agent_id=${id}`;
      await sql`DELETE FROM evaluation_comparisons WHERE agent_id=${id}`;
      await sql`DELETE FROM evaluation_cases WHERE agent_id=${id}`;
      await sql`DELETE FROM simulation_runs WHERE agent_id=${id}`;
      await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
      await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
      await sql`DELETE FROM agents WHERE id=${id}`;
    }
  } finally {
    await sql.end();
  }
});

async function agent(budgets: AgentBudgets = budgetDefaults) {
  const id = randomUUID();
  ids.push(id);
  await sql`
    INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools)
    VALUES (${id}, 'Knowledge Agent', 'Answer with citations', 'shadow',
      ${sql.json(budgets)}, ${sql.json([KNOWLEDGE_SEARCH_TOOL])})
  `;
  return id;
}

async function configure(agentId: string) {
  const [version] = await sql<{ id: string }[]>`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${agentId}, 1, config || '{"name":"Knowledge Agent"}', 'test' FROM templates WHERE id='support'
    RETURNING id`;
  return version.id;
}

async function original(agentId: string, documentId: string, revision: string, content: string) {
  const key = `agents/${agentId}/knowledge/${documentId}/${revision}/support.md`;
  const body = Buffer.from(content);
  await putObject(key, body, 'text/markdown');
  objectKeys.push(key);
  return { key, size: body.length };
}

async function document(agentId: string, content: string) {
  const documentId = randomUUID();
  const revision = randomUUID();
  const object = await original(agentId, documentId, revision, content);
  await sql`
    INSERT INTO knowledge_documents(id, agent_id, revision, filename, title, content_kind, mime_type, byte_size, object_key)
    VALUES (${documentId},${agentId},${revision},'support.md','Support','markdown','text/markdown',${object.size},${object.key})
  `;
  return { documentId, agentId, revision };
}

async function withStub(test: () => Promise<void>) {
  const old = process.env.KNOWLEDGE_EMBEDDING_STUB;
  process.env.KNOWLEDGE_EMBEDDING_STUB = 'true';
  try {
    await test();
  } finally {
    if (old === undefined) delete process.env.KNOWLEDGE_EMBEDDING_STUB;
    else process.env.KNOWLEDGE_EMBEDDING_STUB = old;
  }
}

async function requeue(payload: Awaited<ReturnType<typeof document>>) {
  const revision = randomUUID();
  await sql`UPDATE knowledge_documents SET revision=${revision}, status='pending', processing_token=NULL
    WHERE id=${payload.documentId}`;
  return { ...payload, revision };
}

test('indexes Markdown, reuses embeddings, and searches only this agent’s compatible ready chunks', () =>
  withStub(async () => {
    const agentId = await agent();
    const otherAgentId = await agent();
    let payload = await document(
      agentId,
      'Support hotline is 555-1234.\n\n# Billing\nInvoices arrive monthly.',
    );
    let embedCalls = 0;
    const countingEmbedMany = async (values: string[]) => {
      embedCalls += 1;
      return stub.embedMany(values);
    };
    await processKnowledgeDocument(payload, countingEmbedMany);
    payload = await requeue(payload);
    await processKnowledgeDocument(payload, countingEmbedMany);
    expect(embedCalls).toBe(1);
    const [ready] =
      await sql`SELECT status, chunk_count, embedded_count FROM knowledge_documents WHERE id=${payload.documentId}`;
    expect(ready).toMatchObject({ status: 'ready', chunk_count: 2, embedded_count: 2 });

    const request = { agentId, query: 'support hotline', embedQuery: stub.embedOne };
    const result = await searchKnowledge(request);
    expect(result.hits[0]).toMatchObject({
      sourceFilename: 'support.md',
      content: 'Support hotline is 555-1234.',
    });
    const isolated = await searchKnowledge({ ...request, agentId: otherAgentId });
    expect(isolated.hits).toEqual([]);
    const oldModel = process.env.KNOWLEDGE_EMBEDDING_MODEL;
    process.env.KNOWLEDGE_EMBEDDING_MODEL = 'openai/text-embedding-3-large';
    try {
      const old = await searchKnowledge({
        agentId,
        query: request.query,
        embedQuery: () => {
          throw new Error('Incompatible vectors should not be searched');
        },
      });
      expect(old.hits[0]?.vectorScore).toBeNull();
      await processKnowledgeDocument(await requeue(payload), countingEmbedMany);
      expect(embedCalls).toBe(2);
      const updated = await searchKnowledge({
        agentId,
        query: request.query,
        embedQuery: stub.embedOne,
      });
      expect(updated.hits[0]?.vectorScore).not.toBeNull();
    } finally {
      if (oldModel === undefined) delete process.env.KNOWLEDGE_EMBEDDING_MODEL;
      else process.env.KNOWLEDGE_EMBEDDING_MODEL = oldModel;
    }
  }));

test('a replacement stays pending when a previous processor or dead-letter callback finishes', () =>
  withStub(async () => {
    const agentId = await agent();
    const current = await document(agentId, '# Former policy\nOld support hotline.');
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const processing = processKnowledgeDocument(current, async (values) => {
      started.resolve();
      await resume.promise;
      return stub.embedMany(values);
    });
    try {
      await Promise.race([started.promise, processing]);
      const during = await searchKnowledge({
        agentId,
        query: 'Old support hotline',
        embedQuery: stub.embedOne,
      });
      expect(during.hits).toEqual([]);
      const next = { ...current, revision: randomUUID() };
      const object = await original(
        agentId,
        current.documentId,
        next.revision,
        '# Replacement\nNew support hotline.',
      );
      await sql.begin(async (tx) => {
        await tx`UPDATE knowledge_documents SET revision=${next.revision}, object_key=${object.key},
        byte_size=${object.size}, status='pending', processing_token=NULL, chunk_count=0, embedded_count=0
        WHERE id=${current.documentId}`;
        await tx`DELETE FROM knowledge_chunks WHERE document_id=${current.documentId}`;
      });
      resume.resolve();
      await processing;
      const [pending] =
        await sql`SELECT status, embedded_count FROM knowledge_documents WHERE id=${current.documentId}`;
      expect(pending).toMatchObject({ status: 'pending', embedded_count: 0 });
      await processKnowledgeDocument(next, stub.embedMany);
      await finalizeFailedKnowledgeJob(current, 'Old job failed');
      const [ready] =
        await sql`SELECT status, embedded_count FROM knowledge_documents WHERE id=${current.documentId}`;
      expect(ready).toMatchObject({ status: 'ready', embedded_count: 1 });
    } finally {
      resume.resolve();
      await processing;
    }
  }));

test('paid indexing records embedding spend and a subsequent search cannot exceed the cap', async () => {
  const agentId = await agent({ ...budgetDefaults, dailySpendCents: 5, monthlySpendCents: 5 });
  const payload = await document(agentId, 'The support hotline is 555-1234.');
  const fetchBefore = globalThis.fetch;
  const oldKey = process.env.OPENROUTER_API_KEY;
  const oldStub = process.env.KNOWLEDGE_EMBEDDING_STUB;
  process.env.OPENROUTER_API_KEY = 'test-only-embedding-key';
  process.env.KNOWLEDGE_EMBEDDING_STUB = 'false';
  let dispatches = 0;
  globalThis.fetch = (async (url, init) => {
    if (String(url).endsWith('/endpoints'))
      return Response.json({
        data: {
          endpoints: [
            { tag: 'provider-test', context_length: 1000, pricing: { prompt: '0.000032' } },
          ],
        },
      });
    expect(String(url)).toBe('https://openrouter.ai/api/v1/embeddings');
    const request = JSON.parse(init?.body as string);
    expect(request.dimensions).toBe(1536);
    expect(request.provider).toMatchObject({ only: ['provider-test'], allow_fallbacks: false });
    dispatches += 1;
    const vectors = await stub.embedMany(request.input);
    return Response.json({
      object: 'list',
      model: request.model,
      data: vectors.map((embedding, index) => ({ embedding, index, object: 'embedding' })),
      usage: { prompt_tokens: 1, total_tokens: 1, cost: 0.03 },
    });
  }) as typeof fetch;
  try {
    await processKnowledgeDocument(
      payload,
      openRouterEmbedders('test-only-embedding-key', agentId).embedMany,
    );
    const embedders = await resolveKnowledgeEmbedders(agentId);
    const refused = await searchKnowledge({
      agentId,
      query: 'support hotline',
      embedQuery: embedders.embedOne,
    }).catch((error: unknown) => error);
    expect(String(refused)).toContain('Daily OpenRouter spend reservation');
    expect(dispatches).toBe(1);
    const [day] =
      await sql`SELECT requests, spend_micros FROM usage_counters WHERE agent_id=${agentId} AND period='day'`;
    expect(day).toMatchObject({ requests: 1, spend_micros: '30000' });
  } finally {
    globalThis.fetch = fetchBefore;
    if (oldKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = oldKey;
    if (oldStub === undefined) delete process.env.KNOWLEDGE_EMBEDDING_STUB;
    else process.env.KNOWLEDGE_EMBEDDING_STUB = oldStub;
  }
});

test('a test session answers from a policy-checked source, and an evaluation pays for no embedding', () =>
  withStub(async () => {
    const agentId = await agent(uncapped);
    const passage = 'The support hotline is 555-1234.';
    await processKnowledgeDocument(await document(agentId, passage), stub.embedMany);
    const configured = { id: agentId, configurationId: await configure(agentId) };
    for (const kind of ['playground', 'evaluation'] as const) {
      const sessionId = await openSession(configured, { kind });
      const { results, requests } = await act(sql, sessionId, [
        ['search_knowledge', { query: 'support hotline' }],
      ]);
      expect(results[0]).toEqual({ untrustedResults: [{ title: 'Support', passage }] });
      expect(JSON.stringify(requests[1].messages)).toContain(passage);
      const [policy] = await sql`SELECT decision FROM policy_decisions
        WHERE session_id=${sessionId} AND action_type=${KNOWLEDGE_SEARCH_TOOL}`;
      expect(policy.decision).toBe('allow');
    }
  }));

test('shared grants scope both rankings and citations, including a revoke during embedding', () =>
  withStub(async () => {
    const sarah = await agent(uncapped);
    const john = await agent(uncapped);
    const maya = await agent(uncapped);
    for (const id of [sarah, john, maya]) await configure(id);
    const actor = 'knowledge-test@example.com';
    const { libraryId } = await insertKnowledgeLibrary(actor, `Handbook ${randomUUID()}`);
    const { libraryId: isolatedLibrary } = await insertKnowledgeLibrary(
      actor,
      `Isolated ${randomUUID()}`,
    );
    if (!libraryId || !isolatedLibrary) throw new Error('Expected two libraries');
    libraryIds.push(libraryId, isolatedLibrary);

    const query = 'handbook travel policy';
    const passage = 'The handbook travel policy requires advance approval.';
    const documentId = randomUUID();
    const revision = randomUUID();
    const key = `knowledge-libraries/${libraryId}/knowledge/${documentId}/handbook.txt`;
    await putObject(key, Buffer.from(passage), 'text/plain');
    objectKeys.push(key);
    await sql`
      INSERT INTO knowledge_documents(id,library_id,revision,filename,title,content_kind,mime_type,byte_size,object_key)
      VALUES (${documentId},${libraryId},${revision},'handbook.txt','Handbook','plain','text/plain',
        ${Buffer.byteLength(passage)},${key})
    `;
    let indexingCalls = 0;
    await processKnowledgeDocument({ documentId, libraryId, revision }, (values) => {
      indexingCalls += 1;
      return stub.embedMany(values);
    });
    const [chunk] = await sql`SELECT id FROM knowledge_chunks WHERE document_id=${documentId}`;
    expect(chunk?.id).toBeDefined();

    // Populate a full candidate window of unauthorized, stronger matches in each ranker.
    const [isolated] = await sql`
      INSERT INTO knowledge_documents(library_id,filename,title,content_kind,mime_type,byte_size,object_key,status)
      VALUES (${isolatedLibrary},'isolated.txt','Isolated','plain','text/plain',1,'test-only','ready')
      RETURNING id
    `;
    const exactVector = `[${(await stub.embedOne(query)).join(',')}]`;
    await sql`
      INSERT INTO knowledge_chunks(document_id,chunk_index,content,content_hash,source_filename,source_title,
        start_offset,end_offset,embedding,embedding_model,embedding_dimensions)
      SELECT ${isolated.id}, i, repeat(${query} || ' ', 10), i::text, 'isolated.txt', 'Isolated',
        0, 220, ${exactVector}::vector, ${knowledgeEmbeddingModelId()}, 1536
      FROM generate_series(1, 30) AS i
    `;

    await setKnowledgeLibraryGrant(actor, libraryId, sarah, true);
    await setKnowledgeLibraryGrant(actor, libraryId, sarah, true);
    await setKnowledgeLibraryGrant(actor, libraryId, john, true);
    const [grants] =
      await sql`SELECT count(*)::int AS count FROM knowledge_library_grants WHERE library_id=${libraryId}`;
    expect(grants.count).toBe(2);

    const search = (agentId: string) =>
      searchKnowledge({ agentId, query, limit: 1, embedQuery: stub.embedOne });
    const ask = async (agentId: string) =>
      (await act(sql, await mission(agentId), [['search_knowledge', { query }]])).results[0];
    for (const agentId of [sarah, john]) {
      const found = await search(agentId);
      expect(found.hits).toHaveLength(1);
      expect(found.hits[0]).toMatchObject({
        documentId,
        chunkId: chunk.id,
        content: passage,
        vectorScore: expect.any(Number),
        textScore: expect.any(Number),
      });
      expect(await ask(agentId)).toEqual({ untrustedResults: [{ title: 'Handbook', passage }] });
    }
    expect(indexingCalls).toBe(1);
    expect(await ask(maya)).toEqual({ untrustedResults: [] });

    const inFlight = await searchKnowledge({
      agentId: john,
      query,
      embedQuery: async (value) => {
        await setKnowledgeLibraryGrant(actor, libraryId, john, false);
        return stub.embedOne(value);
      },
    });
    expect(inFlight.hits).toEqual([]);
    await setKnowledgeLibraryGrant(actor, libraryId, john, false);
    expect((await search(john)).hits).toEqual([]);
    expect((await search(sarah)).hits[0]?.documentId).toBe(documentId);
    const [auditCount] = await sql`
      SELECT count(*)::int AS count FROM audit
      WHERE action LIKE ${`%knowledge library ${libraryId} access for agent %`}
    `;
    expect(auditCount.count).toBe(3);

    await sql`UPDATE agents SET enabled_tools='[]'::jsonb WHERE id=${sarah}`;
    expect(await ask(sarah)).toEqual({ error: 'There is no tool named search_knowledge.' });
  }));

test('upgrading a private library preserves ready documents, queued jobs, and saved citations', () =>
  withStub(async () => {
    const schema = `knowledge_upgrade_${randomUUID().replaceAll('-', '')}`;
    const scopedUrl = new URL(databaseUrl);
    scopedUrl.searchParams.set('search_path', `${schema},public`);
    await sql`CREATE SCHEMA ${sql(schema)}`;
    const upgrade = postgres(scopedUrl.toString(), { max: 1, onnotice: () => {} });
    const oldUrl = process.env.DATABASE_URL;
    await closeDb();
    process.env.DATABASE_URL = scopedUrl.toString();
    try {
      const migrationsDir = new URL('../apps/web/drizzle/', import.meta.url);
      const nextMigration = '0019_shared_knowledge_libraries.sql';
      const migrations = await listMigrationFiles();
      for (const name of migrations.filter((name) => name < nextMigration)) {
        await upgrade.unsafe(await readFile(new URL(name, migrationsDir), 'utf8'));
      }

      const [owner] =
        await upgrade`INSERT INTO agents (name,mission) VALUES ('Owner','Answer') RETURNING id`;
      const [other] =
        await upgrade`INSERT INTO agents (name,mission) VALUES ('Other','Answer') RETURNING id`;
      const [version] = await upgrade`
        INSERT INTO agent_configurations (agent_id,version,config,actor)
        SELECT ${owner.id},1,config,'test' FROM templates WHERE id='support' RETURNING id
      `;
      const documentId = randomUUID();
      const queuedId = randomUUID();
      const revision = randomUUID();
      const passage = 'Private migration reference.';
      const pending = await original(owner.id, queuedId, revision, 'Private queued reference.');
      await upgrade`
        INSERT INTO knowledge_documents(id,agent_id,revision,filename,title,content_kind,mime_type,byte_size,object_key,status)
        VALUES
          (${documentId},${owner.id},${revision},'private.txt','Private','plain','text/plain',1,'existing-object','ready'),
          (${queuedId},${owner.id},${revision},'queued.md','Queued','markdown','text/markdown',${pending.size},${pending.key},'pending')
      `;
      const [chunk] = await upgrade`
        INSERT INTO knowledge_chunks(document_id,agent_id,chunk_index,content,content_hash,source_filename,source_title,start_offset,end_offset)
        VALUES (${documentId},${owner.id},0,${passage},'hash','private.txt','Private',0,${passage.length})
        RETURNING id
      `;
      const payload = { agentId: owner.id, documentId: queuedId, revision };
      await upgrade`
        INSERT INTO jobs(type,payload) VALUES ('knowledge.process',${upgrade.json(payload)})
      `;
      const snapshot = {
        actions: [],
        steps: [{ stage: 'main', decision: { answer: 'Private reference [1].', citations: [1] } }],
        knowledge: {
          status: 'allow',
          hits: [
            {
              chunkId: chunk.id,
              documentId,
              sourceFilename: 'private.txt',
              page: null,
              section: null,
              content: passage,
            },
          ],
        },
      };
      const [saved] = await upgrade`
        INSERT INTO simulation_runs(agent_id,configuration_id,input,status,result,actor,expires_at)
        VALUES (${owner.id},${version.id},'private migration','completed',${upgrade.json(snapshot)},'test',now())
        RETURNING id
      `;

      for (const name of migrations.filter((name) => name >= nextMigration)) {
        await upgrade.unsafe(await readFile(new URL(name, migrationsDir), 'utf8'));
      }
      const [preserved] =
        await upgrade`SELECT agent_id, library_id, object_key FROM knowledge_documents WHERE id=${documentId}`;
      expect(preserved).toEqual({
        agent_id: owner.id,
        library_id: null,
        object_key: 'existing-object',
      });
      const retrieve = (agentId: string, query: string) =>
        searchKnowledge({ agentId, query, embedQuery: stub.embedOne });
      expect((await retrieve(owner.id, 'private migration')).hits[0]?.chunkId).toBe(chunk.id);
      expect((await retrieve(other.id, 'private migration')).hits).toEqual([]);

      const [queued] = await upgrade`SELECT payload FROM jobs WHERE type='knowledge.process'`;
      expect(queued.payload).toEqual(payload);
      await processKnowledgeDocument(queued.payload, stub.embedMany);
      expect((await retrieve(owner.id, 'private queued')).hits[0]?.documentId).toBe(queuedId);

      const [run] = await upgrade<
        { result: SimulationResult }[]
      >`SELECT result FROM simulation_runs WHERE id=${saved.id}`;
      const citation = groundedAnswerFromResult(run.result)?.sources[0];
      expect(knowledgeSourceSchema.parse(citation)).toMatchObject({
        id: 1,
        documentId,
        content: passage,
      });
      if (!citation) throw new Error('Expected a saved citation');
      expect(knowledgeSourceSchema.parse({ ...citation, documentId: undefined }).content).toBe(
        passage,
      );
    } finally {
      await closeDb();
      process.env.DATABASE_URL = oldUrl;
      await upgrade.end();
      await sql`DROP SCHEMA ${sql(schema)} CASCADE`;
    }
  }));
