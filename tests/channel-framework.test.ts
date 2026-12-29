import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import { claimJobs, completeJob } from '@/lib/queue/jobs';
import { registerChannel } from '@/lib/runtime/channels/registry';
import {
  MEMORY_MAINTENANCE_JOB,
  processMemoryMaintenance,
  scheduleMemoryMaintenance,
} from '@/lib/runtime/memory/retention';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { getPersonContextForAgent } from '@/lib/runtime/people/history';
import { encryptCredential } from '@/lib/runtime/secrets';
import { persistArchived } from '@/lib/server/lifecycle-mutations';
import { saveMemoryRetention } from '@/lib/server/memory-mutations';
import { selectAgentMemoryEvidence } from '@/lib/server/memory-queries';
import { persistChannelGrant, reviewProposedAction } from '@/lib/server/policy-mutations';

import { act, heldMission, inbox, mission } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const ids: string[] = [];
const admin = 'channel-test@example.test';
const workerId = 'fixture-channel-worker';
const channel = 'fixture-chat';
const actionType = 'fixture-chat.reply';
const requirement = 'Northstar requires SSO for the pilot.';
const signal = new AbortController().signal;
const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };

afterAll(async () => {
  try {
    for (const id of ids) {
      await sql`DELETE FROM outbound_actions WHERE agent_id=${id}`;
      await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
      await sql`DELETE FROM action_intents WHERE agent_id=${id}`;
      await sql`DELETE FROM usage_counters WHERE agent_id=${id}`;
      await sql`DELETE FROM source_events WHERE agent_id=${id}`;
      await sql`DELETE FROM simulation_runs WHERE agent_id=${id}`;
      await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
      await sql`DELETE FROM agent_credentials WHERE agent_id=${id}`;
      await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
      await sql`DELETE FROM agents WHERE id=${id}`;
    }
  } finally {
    await sql.end();
  }
});

async function seedAgent(enabledTools: string[]) {
  const id = randomUUID();
  ids.push(id);
  await sql`INSERT INTO agents (id, name, mission, lifecycle, budgets, enabled_tools)
    VALUES (${id}, 'Channel fixture', 'Help with pilots', 'live', ${sql.json(budgets)}, ${sql.json(enabledTools)})`;
  await sql`INSERT INTO agent_configurations (agent_id, version, config, actor)
    SELECT ${id}, 1, config || '{"name":"Channel fixture"}', ${admin} FROM templates WHERE id='support'`;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture-only')})`;
  return { id };
}

async function claim(type: string, agentId: string) {
  const claimed = (await claimJobs({ workerId, limit: 20, types: [type] })).find(
    (job) => job.payload.agentId === agentId,
  );
  expect(claimed).toBeDefined();
  return claimed!;
}

test('a new channel uses shared policy, review, dispatch, People, memory and retention', async () => {
  const deliveries: string[] = [];
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    actions: [
      {
        type: actionType,
        provider: channel,
        alwaysRequiresApproval: true,
        async prepareDelivery(_tx, outbound, intent) {
          return {
            recipients: intent.recipients,
            async send() {
              deliveries.push(outbound.body);
              return { ok: true, id: 'fixture-delivery', raw: {} };
            },
          };
        },
      },
    ],
  });
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  const encryptionKey = process.env.ORBIT_ENCRYPTION_KEY;
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    const owner = await seedAgent([]);
    const other = await seedAgent([]);
    expect(await persistChannelGrant(admin, owner.id, actionType, true)).toHaveProperty('message');
    const author = randomUUID();
    const received = async (agentId: string) => {
      const [row] = await sql`INSERT INTO source_events
        (agent_id, provider, provider_event_id, payload, text, author_id, author_name)
        VALUES (${agentId}, ${channel}, 'message-1', '{}', ${requirement}, ${author}, 'Northstar admin')
        RETURNING id, person_identity_id`;
      return row!;
    };
    const source = await received(owner.id);
    const [identity] =
      await sql`SELECT channel, person_id FROM person_identities WHERE id=${source.person_identity_id}`;
    expect(identity?.channel).toBe(channel);
    const { results } = await act(sql, await mission(owner.id), [
      [
        'save_memory',
        {
          kind: 'company',
          subject: 'Northstar',
          topic: 'SSO requirement',
          fact: requirement,
          source: source.id as string,
          quote: requirement,
        },
      ],
    ]);
    expect(results[0]).toHaveProperty('saved', true);

    const propose = async (agentId: string) => {
      const held = await heldMission(sql, agentId);
      return await authorizeAction((await loadPolicyContext(agentId, admin, held))!, {
        type: actionType,
        recipients: [author],
        idempotencyKey: randomUUID(),
        executionToken: held.executionToken,
        payload: { draft: 'Thanks. We support SSO.' },
      });
    };
    expect(await propose(other.id)).toMatchObject({
      decision: 'deny',
      reasons: [expect.stringContaining('not enabled')],
    });
    const proposal = await propose(owner.id);
    expect(proposal.decision).toBe('needs-approval');
    expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${owner.id}`).toHaveLength(0);
    expect(
      await reviewProposedAction(admin, other.id, proposal.intentId, 'approved'),
    ).toHaveProperty('error');
    expect(
      await reviewProposedAction(admin, owner.id, proposal.intentId, 'approved'),
    ).toMatchObject({ message: expect.stringContaining('goes out shortly') });
    const sendJob = await claim(CHANNEL_OUTBOUND_JOB, owner.id);
    await processOutboundJob(sendJob, signal);
    await processOutboundJob(sendJob, signal);
    await completeJob(sendJob.id, workerId);
    expect(deliveries).toEqual(['Thanks. We support SSO.']);
    const [delivery] =
      await sql`SELECT id, status, provider_message_id FROM outbound_actions WHERE agent_id=${owner.id}`;
    expect(delivery).toMatchObject({ status: 'sent', provider_message_id: 'fixture-delivery' });
    expect(JSON.stringify(await inbox(sql, await mission(owner.id)))).toContain(actionType);

    const history = await getPersonContextForAgent(owner.id, identity!.person_id);
    expect(history.interactions.map(({ channel, sent }) => ({ channel, sent }))).toEqual([
      { channel, sent: true },
      { channel, sent: false },
    ]);
    expect((await getPersonContextForAgent(other.id, identity!.person_id)).interactions).toEqual(
      [],
    );
    const memory = async (agentId: string, kind: string) =>
      (
        await sql`SELECT id, revision FROM agent_memories
          WHERE agent_id=${agentId} AND subject_kind=${kind}`
      )[0]!;
    const outcome = await memory(owner.id, 'outcome');
    expect(await selectAgentMemoryEvidence(owner.id, outcome.id, outcome.revision)).toMatchObject({
      quote: 'Provider accepted (fixture-chat.reply).',
      source: { id: delivery!.id, label: 'Recorded send' },
    });
    expect(await selectAgentMemoryEvidence(other.id, outcome.id, outcome.revision)).toBeNull();

    // Retention: old memories go, a fact that was learned again keeps only its newest revision.
    await sql`INSERT INTO person_relationship_notes (agent_id, source_event_id, summary, excerpt, created_at)
      VALUES (${owner.id}, ${source.id}, ${requirement}, ${requirement}, now()-interval '2 days')`;
    const foreign = await received(other.id);
    await act(sql, await mission(other.id), [
      [
        'save_memory',
        {
          kind: 'company',
          subject: 'Northstar',
          topic: 'SSO requirement',
          fact: requirement,
          source: foreign.id as string,
          quote: requirement,
        },
      ],
    ]);
    const fact = await memory(owner.id, 'company');
    await sql`UPDATE agent_memories SET learned_at=now()-interval '2 days'
      WHERE agent_id IN (${owner.id},${other.id})`;
    const [replacement] = await sql`UPDATE agent_memories
      SET revision=gen_random_uuid(),learned_at=now() WHERE id=${fact.id} RETURNING revision`;
    expect(await selectAgentMemoryEvidence(owner.id, fact.id, fact.revision)).not.toBeNull();
    expect(
      await saveMemoryRetention(admin, owner.id, {
        factDays: 1,
        noteDays: 1,
        outcomeDays: 1,
        intervalDays: 7,
      }),
    ).toHaveProperty('message');
    await Promise.all([scheduleMemoryMaintenance(), scheduleMemoryMaintenance()]);
    const maintenance = await claim(MEMORY_MAINTENANCE_JOB, owner.id);
    expect(
      await sql`SELECT id FROM jobs WHERE type=${MEMORY_MAINTENANCE_JOB} AND payload->>'agentId'=${owner.id}`,
    ).toHaveLength(1);
    await processMemoryMaintenance(owner.id);
    await processMemoryMaintenance(owner.id);
    await completeJob(maintenance.id, workerId);
    expect(await selectAgentMemoryEvidence(owner.id, fact.id, fact.revision)).toBeNull();
    expect(
      await selectAgentMemoryEvidence(owner.id, fact.id, replacement!.revision),
    ).not.toBeNull();
    for (const { id } of [owner, other])
      expect([
        ...(await sql`SELECT subject_kind FROM agent_memories WHERE agent_id=${id}`),
      ]).toEqual([{ subject_kind: 'company' }]);
    expect(
      await sql`SELECT 1 FROM person_relationship_notes WHERE agent_id=${owner.id}`,
    ).toHaveLength(0);
    expect(await sql`SELECT 1 FROM outbound_actions WHERE id=${delivery!.id}`).toHaveLength(1);
    expect(
      await sql`SELECT 1 FROM agents WHERE id=${owner.id} AND memory_next_maintenance_at > now()+interval '6 days'`,
    ).toHaveLength(1);
  } finally {
    unregister();
    await sql`UPDATE controls SET paused=${controls?.paused ?? true} WHERE id=1`;
    if (encryptionKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = encryptionKey;
  }
});

test('an archived agent keeps its memories past their limit until it is restored', async () => {
  const { id } = await seedAgent([]);
  const sessionId = await mission(id);
  await sql`INSERT INTO agent_memories
    (agent_id,session_id,subject_kind,subject,topic,identity_key,fact,quote,source_kind,source_id,source_at,learned_at)
    VALUES (${id},${sessionId},'company','Northstar','SSO','northstar:sso',${requirement},${requirement},
      'event',${randomUUID()},now(),now()-interval '30 days')`;
  const limits = { factDays: 1, noteDays: 1, outcomeDays: 1, intervalDays: 1 } as const;
  expect(await saveMemoryRetention(admin, id, limits)).toHaveProperty('message');
  const kept = async () => (await sql`SELECT 1 FROM agent_memories WHERE agent_id=${id}`).length;
  const queued = async () =>
    (
      await sql`SELECT 1 FROM jobs WHERE type=${MEMORY_MAINTENANCE_JOB} AND payload->>'agentId'=${id}`
    ).length;

  await persistArchived(admin, id, true);
  await scheduleMemoryMaintenance();
  expect(await queued()).toBe(0);
  // A job claimed just before archiving finds nothing to do either.
  await processMemoryMaintenance(id);
  expect(await kept()).toBe(1);

  await persistArchived(admin, id, false);
  await scheduleMemoryMaintenance();
  expect(await queued()).toBe(1);
  await processMemoryMaintenance(id);
  expect(await kept()).toBe(0);
});
