import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import { claimJobs, completeJob, releaseClaim } from '@/lib/queue/jobs';
import {
  CHANNEL_EVENT_JOB,
  ingestChannelEvent,
  processChannelEventJob,
} from '@/lib/runtime/channels/ingest';
import { channelRoutines, registerChannel } from '@/lib/runtime/channels/registry';
import {
  EVALUATION_REPLAY_JOB,
  processEvaluationReplayJob,
  saveEvaluationCase,
  startEvaluationComparison,
} from '@/lib/runtime/evaluation';
import { processSimulationJob } from '@/lib/runtime/execute';
import {
  MEMORY_MAINTENANCE_JOB,
  processMemoryMaintenance,
  scheduleMemoryMaintenance,
} from '@/lib/runtime/memory/retention';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { getPersonContextForAgent } from '@/lib/runtime/people/history';
import { publishingHistory } from '@/lib/runtime/routines/history';
import { encryptCredential } from '@/lib/runtime/secrets';
import { SIMULATION_JOB_TYPE } from '@/lib/runtime/simulation';
import type { ModelCall } from '@/lib/runtime/simulation';
import { saveMemoryRetention } from '@/lib/server/memory-mutations';
import { selectAgentMemoryEvidence } from '@/lib/server/memory-queries';
import { persistChannelGrant, reviewProposedAction } from '@/lib/server/policy-mutations';
import { persistRoutineSetting } from '@/lib/server/routine-mutations';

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
      await sql`DELETE FROM evaluation_comparisons WHERE agent_id=${id}`;
      await sql`DELETE FROM evaluation_cases WHERE agent_id=${id}`;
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
  const config = {
    name: 'Channel fixture',
    mission: 'Help with pilots',
    role: '',
    personality: '',
    instructions: '',
    engagementCriteria: '',
    mainModel: 'fixture/main',
    evaluatorModel: 'fixture/eval',
  };
  const [first, second] = await sql<{ id: string }[]>`
    INSERT INTO agent_configurations (agent_id, version, config, actor)
    VALUES (${id}, 1, ${sql.json(config)}, ${admin}), (${id}, 2, ${sql.json(config)}, ${admin})
    RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture-only')})`;
  return { id, first: first!.id, second: second!.id };
}

async function claim(type: string, agentId: string) {
  const claimed = (await claimJobs({ workerId, limit: 20, types: [type] })).find(
    (job) => job.payload.agentId === agentId,
  );
  expect(claimed).toBeDefined();
  return claimed!;
}

test('a new channel uses shared intake, policy, dispatch, memory, People and replay', async () => {
  const deliveries: Array<{ body: string; key: string }> = [];
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    run: { mode: 'evaluate', stages: ['evaluator', 'main'] },
    actions: [
      {
        type: actionType,
        provider: channel,
        alwaysRequiresApproval: true,
        async prepareDelivery(_tx, outbound, intent) {
          return {
            recipients: intent.recipients,
            async send() {
              deliveries.push({ body: outbound.body, key: outbound.idempotencyKey });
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
    const inbound = {
      agentId: owner.id,
      channel,
      externalId: 'message-1',
      text: requirement,
      authorId: author,
      authorName: 'Northstar admin',
      recipients: [author],
    };
    const received = await ingestChannelEvent(inbound);
    expect(received).not.toBeNull();
    expect(await ingestChannelEvent(inbound)).toBeNull();
    const receivedJob = await claim(CHANNEL_EVENT_JOB, owner.id);
    await processChannelEventJob(receivedJob);
    await processChannelEventJob(receivedJob);
    await completeJob(receivedJob.id, workerId);
    const [source] =
      await sql`SELECT run_id, person_identity_id FROM source_events WHERE id=${received!.sourceId}`;
    const [identity] =
      await sql`SELECT channel, person_id FROM person_identities WHERE id=${source!.person_identity_id}`;
    expect(identity?.channel).toBe(channel);
    expect(await sql`SELECT id FROM simulation_runs WHERE agent_id=${owner.id}`).toHaveLength(1);

    const model: ModelCall = async (request) => {
      expect(request.actionTypes).toContain(actionType);
      return {
        decision: {
          relevant: true,
          priority: 1,
          reason: 'Pilot requirement',
          ...(request.grounded ? { answer: null, citations: [], memoryCitations: [] } : {}),
          actions: [
            {
              type: actionType,
              reason: 'Acknowledge requirement',
              draft: 'Thanks. We support SSO.',
            },
          ],
        },
        relationshipNote: { summary: requirement, excerpt: requirement },
        memoryCandidates: [
          {
            subjectKind: 'company',
            subject: 'Northstar',
            topic: 'SSO requirement',
            fact: requirement,
            quote: requirement,
          },
        ],
        inputTokens: 3,
        outputTokens: 5,
        costMicros: 0,
      };
    };
    const runJob = await claim(SIMULATION_JOB_TYPE, owner.id);
    await processSimulationJob(runJob.payload, () => model, signal, { jobId: runJob.id, workerId });
    const [run] =
      await sql`SELECT status, channel, origin FROM simulation_runs WHERE id=${source!.run_id}`;
    expect(run).toMatchObject({ status: 'awaiting_approval', channel, origin: 'channel' });
    const [intent] =
      await sql`SELECT id FROM action_intents WHERE run_id=${source!.run_id} AND review_status='pending'`;
    expect(intent).toBeDefined();
    expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${owner.id}`).toHaveLength(0);
    expect(await reviewProposedAction(admin, other.id, intent!.id, 'approved')).toHaveProperty(
      'error',
    );
    expect(await reviewProposedAction(admin, owner.id, intent!.id, 'approved')).toMatchObject({
      message: expect.stringContaining('goes out shortly'),
    });
    const resumeApprovedRun = async () => {
      const resumedJob = await claim(SIMULATION_JOB_TYPE, owner.id);
      await processSimulationJob(
        resumedJob.payload,
        () => async () => {
          throw new Error('Approval should resume without another paid model call.');
        },
        signal,
        { jobId: resumedJob.id, workerId },
      );
      await completeJob(resumedJob.id, workerId);
    };
    await resumeApprovedRun();
    const [completed] = await sql`SELECT status FROM simulation_runs WHERE id=${source!.run_id}`;
    expect(completed?.status).toBe('completed');
    const sendJob = await claim(CHANNEL_OUTBOUND_JOB, owner.id);
    await processOutboundJob(sendJob, signal);
    await processOutboundJob(sendJob, signal);
    await completeJob(sendJob.id, workerId);
    expect(deliveries).toEqual([{ body: 'Thanks. We support SSO.', key: expect.any(String) }]);
    const [delivery] =
      await sql`SELECT id, status, provider_message_id FROM outbound_actions WHERE intent_id=${intent!.id}`;
    expect(delivery).toMatchObject({ status: 'sent', provider_message_id: 'fixture-delivery' });

    const history = await getPersonContextForAgent(owner.id, identity!.person_id);
    expect(history.interactions.map(({ channel, sent }) => ({ channel, sent }))).toEqual([
      { channel, sent: true },
      { channel, sent: false },
    ]);
    expect([...history.notes]).toEqual([expect.objectContaining({ excerpt: requirement })]);
    expect((await getPersonContextForAgent(other.id, identity!.person_id)).interactions).toEqual(
      [],
    );
    const memories =
      await sql`SELECT id, revision, source_id FROM agent_memories WHERE agent_id=${owner.id} AND subject_kind='company'`;
    expect(memories).toHaveLength(1);
    expect(memories[0]?.source_id).toBe(received!.sourceId);
    expect(
      await selectAgentMemoryEvidence(owner.id, memories[0]!.id, memories[0]!.revision),
    ).toMatchObject({ quote: requirement, source: { id: received!.sourceId } });
    expect(
      await selectAgentMemoryEvidence(other.id, memories[0]!.id, memories[0]!.revision),
    ).toBeNull();

    const [outcome] = await sql`SELECT id, revision FROM agent_memories
      WHERE agent_id=${owner.id} AND subject_kind='outcome'`;
    expect(await selectAgentMemoryEvidence(owner.id, outcome!.id, outcome!.revision)).toMatchObject(
      {
        quote: 'Provider accepted (fixture-chat.reply).',
        source: { id: delivery!.id, label: 'Recorded send' },
      },
    );
    expect(await selectAgentMemoryEvidence(other.id, outcome!.id, outcome!.revision)).toBeNull();

    const later = await ingestChannelEvent({
      ...inbound,
      externalId: 'message-2',
      text: 'Does the Northstar pilot require SSO?',
    });
    const laterJob = await claim(CHANNEL_EVENT_JOB, owner.id);
    await processChannelEventJob(laterJob);
    await completeJob(laterJob.id, workerId);
    const recallJob = await claim(SIMULATION_JOB_TYPE, owner.id);
    const recalled: string[] = [];
    const stages: string[] = [];
    const evaluatorDraft = 'Unreviewed evaluator text.';
    const reply = 'Yes, the Northstar pilot requires SSO.';
    await processSimulationJob(
      recallJob.payload,
      () => async (request) => {
        stages.push(request.stage!);
        const context = JSON.parse(request.input);
        recalled.push(
          ...(context.untrustedMemories ?? []).map(({ fact }: { fact: string }) => fact),
        );
        const evaluator = request.stage === 'evaluator';
        if (evaluator) {
          expect(context.untrustedRelationshipContext).toContainEqual(
            expect.objectContaining({ summary: requirement }),
          );
        } else {
          expect(context.untrustedRelationshipContext).toBeUndefined();
          expect(request.system).not.toContain(evaluatorDraft);
        }
        return {
          decision: {
            relevant: true,
            priority: 1,
            reason: 'Follow-up',
            ...(request.grounded ? { answer: null, citations: [], memoryCitations: [] } : {}),
            actions: [
              {
                type: actionType,
                reason: 'Answer the follow-up',
                draft: evaluator ? evaluatorDraft : reply,
              },
            ],
          },
          memoryCandidates: [],
          inputTokens: 3,
          outputTokens: 5,
          costMicros: 0,
        };
      },
      signal,
      { jobId: recallJob.id, workerId },
    );
    await completeJob(recallJob.id, workerId);
    expect(later).not.toBeNull();
    expect(recalled).toContain(requirement);
    expect(stages).toEqual(['evaluator', 'main']);
    const [followUpIntent] = await sql`SELECT intent.id, intent.payload, run.result
      FROM source_events event JOIN simulation_runs run ON run.id=event.run_id
      JOIN action_intents intent ON intent.run_id=run.id
      WHERE event.id=${later!.sourceId} AND intent.review_status='pending'`;
    expect(followUpIntent!.payload.draft).toBe(reply);
    expect(followUpIntent!.result.steps[0].decision.actions[0].draft).toBeNull();
    expect(
      await reviewProposedAction(admin, owner.id, followUpIntent!.id, 'approved'),
    ).toHaveProperty('message');
    await resumeApprovedRun();
    const followUpSend = await claim(CHANNEL_OUTBOUND_JOB, owner.id);
    await processOutboundJob(followUpSend, signal);
    await completeJob(followUpSend.id, workerId);
    expect(deliveries).toEqual([
      { body: 'Thanks. We support SSO.', key: expect.any(String) },
      { body: reply, key: expect.any(String) },
    ]);

    const savedInput = {
      actor: admin,
      title: 'Pilot requirement',
      sourceKind: 'channel' as const,
      sourceRunId: source!.run_id,
      caseInput: '',
    };
    expect(await saveEvaluationCase({ ...savedInput, agentId: other.id })).toHaveProperty('error');
    const saved = await saveEvaluationCase({ ...savedInput, agentId: owner.id });
    if (!('caseId' in saved)) throw new Error(saved.error);
    const [savedCase] =
      await sql`SELECT source_channel, input FROM evaluation_cases WHERE id=${saved.caseId}`;
    expect(savedCase).toMatchObject({ source_channel: channel, input: requirement });
    const started = await startEvaluationComparison({
      actor: admin,
      agentId: owner.id,
      caseId: saved.caseId,
      leftConfigurationId: owner.first,
      rightConfigurationId: owner.second,
    });
    if (!('comparisonId' in started)) throw new Error(started.error);
    const replayJob = await claim(EVALUATION_REPLAY_JOB, owner.id);
    await processEvaluationReplayJob(replayJob.payload, () => model, signal, {
      jobId: replayJob.id,
      workerId,
      jobType: EVALUATION_REPLAY_JOB,
    });
    await completeJob(replayJob.id, workerId);
    const replays =
      await sql`SELECT channel, status FROM simulation_runs WHERE agent_id=${owner.id} AND origin='replay'`;
    expect([...replays]).toEqual([
      { channel, status: 'completed' },
      { channel, status: 'completed' },
    ]);
    const replayPolicy =
      await sql`SELECT decision FROM action_intents JOIN simulation_runs r ON r.id=run_id
        WHERE r.agent_id=${owner.id} AND r.origin='replay' AND action_type=${actionType}`;
    expect(replayPolicy.length).toBeGreaterThan(0);
    expect(replayPolicy.every(({ decision }) => decision === 'suppressed')).toBe(true);
    expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${owner.id}`).toHaveLength(2);
    expect(await sql`SELECT id FROM agent_memories WHERE agent_id=${owner.id}`).toHaveLength(3);

    const otherEvent = await ingestChannelEvent({ ...inbound, agentId: other.id });
    const otherIntake = await claim(CHANNEL_EVENT_JOB, other.id);
    await processChannelEventJob(otherIntake);
    await completeJob(otherIntake.id, workerId);
    const otherRun = await claim(SIMULATION_JOB_TYPE, other.id);
    await processSimulationJob(otherRun.payload, () => model, signal, {
      jobId: otherRun.id,
      workerId,
    });
    await completeJob(otherRun.id, workerId);
    const decisions = await sql`SELECT intent.decision, intent.reasons
      FROM action_intents intent JOIN source_events event ON event.run_id=intent.run_id
      WHERE event.id=${otherEvent!.sourceId} AND intent.action_type=${actionType}`;
    expect(decisions.length).toBeGreaterThan(0);
    for (const decision of decisions) {
      expect(decision).toMatchObject({
        decision: 'deny',
        reasons: [expect.stringContaining('not enabled')],
      });
    }
    expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${other.id}`).toHaveLength(0);
    const [fact] =
      await sql`SELECT id,revision FROM agent_memories WHERE agent_id=${owner.id} AND subject_kind='company'`;
    await sql`UPDATE agent_memories SET learned_at=now()-interval '2 days' WHERE id=${fact!.id}`;
    const [replacement] =
      await sql`UPDATE agent_memories SET revision=gen_random_uuid(),learned_at=now()
      WHERE id=${fact!.id} RETURNING revision`;
    expect(await selectAgentMemoryEvidence(owner.id, fact!.id, fact!.revision)).not.toBeNull();
    await sql`UPDATE agent_memories SET learned_at=now()-interval '2 days' WHERE agent_id IN (${owner.id},${other.id}) AND id<>${fact!.id}`;
    await sql`UPDATE person_relationship_notes SET created_at=now()-interval '2 days' WHERE agent_id=${owner.id}`;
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
    expect(await selectAgentMemoryEvidence(owner.id, fact!.id, fact!.revision)).toBeNull();
    expect(
      await selectAgentMemoryEvidence(owner.id, fact!.id, replacement!.revision),
    ).not.toBeNull();
    expect([
      ...(await sql`SELECT subject_kind FROM agent_memories WHERE agent_id=${owner.id}`),
    ]).toEqual([{ subject_kind: 'company' }]);
    expect([
      ...(await sql`SELECT subject_kind FROM agent_memories WHERE agent_id=${other.id}`),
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

test('accepted channel events retry admission when quota returns and persist rejection reasons', async () => {
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    run: { mode: 'draft', stages: ['evaluator', 'main'] },
  });
  const encryptionKey = process.env.ORBIT_ENCRYPTION_KEY;
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    const agent = await seedAgent([]);
    const inbound = {
      agentId: agent.id,
      channel,
      externalId: 'deferred',
      text: 'Please follow up.',
    };
    const event = (await ingestChannelEvent(inbound))!;
    for (const [limits, reason] of [
      [{ dailyRequests: 0 }, 'Daily request quota reached. Work was deferred.'],
      [{ dailySpendCents: 0 }, 'Daily OpenRouter spend cap reached. Work was deferred.'],
    ] as const) {
      await sql`UPDATE agents SET budgets=${sql.json({ ...budgets, ...limits })} WHERE id=${agent.id}`;
      const claimed = await claim(CHANNEL_EVENT_JOB, agent.id);
      const deferred = await processChannelEventJob(claimed);
      expect(deferred?.deferUntil.getTime()).toBeGreaterThan(Date.now());
      const [waiting] =
        await sql`SELECT run_id,admission_status,admission_reason FROM source_events WHERE id=${event.sourceId}`;
      expect(waiting).toEqual({
        run_id: null,
        admission_status: 'deferred',
        admission_reason: reason,
      });
      expect(
        await releaseClaim(claimed.id, workerId, undefined, deferred!.deferUntil),
      ).toMatchObject({
        status: 'pending',
        attempts: 0,
      });
      await sql`UPDATE jobs SET available_at=now() WHERE id=${claimed.id}`;
    }
    await sql`UPDATE agents SET budgets=${sql.json(budgets)} WHERE id=${agent.id}`;
    expect(await ingestChannelEvent(inbound)).toBeNull();
    const retry = await claim(CHANNEL_EVENT_JOB, agent.id);
    await processChannelEventJob(retry);
    await processChannelEventJob(retry);
    await completeJob(retry.id, workerId);
    const [admitted] =
      await sql`SELECT run_id,admission_status,admission_reason FROM source_events WHERE id=${event.sourceId}`;
    expect(admitted).toEqual({
      run_id: expect.any(String),
      admission_status: 'admitted',
      admission_reason: null,
    });
    expect(await sql`SELECT id FROM simulation_runs WHERE agent_id=${agent.id}`).toHaveLength(1);

    const rejected = (await ingestChannelEvent({ ...inbound, externalId: 'unavailable' }))!;
    await sql`UPDATE simulation_runs SET status='completed' WHERE id=${admitted!.run_id}`;
    await sql`UPDATE jobs SET payload=payload || ${sql.json({ configurationId: randomUUID() })}
      WHERE id=${rejected.jobId}`;
    const missing = await claim(CHANNEL_EVENT_JOB, agent.id);
    expect(await processChannelEventJob(missing)).toBeUndefined();
    await completeJob(missing.id, workerId);
    const [recorded] =
      await sql`SELECT run_id,admission_status,admission_reason FROM source_events WHERE id=${rejected.sourceId}`;
    expect(recorded).toEqual({
      run_id: null,
      admission_status: 'rejected',
      admission_reason: 'The configuration is unavailable. Refresh and try again.',
    });
  } finally {
    unregister();
    if (encryptionKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = encryptionKey;
  }
});

test('a channel run keeps conversation context within its own agent, account and thread', async () => {
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    run: { mode: 'draft', stages: ['evaluator', 'main'] },
  });
  const encryptionKey = process.env.ORBIT_ENCRYPTION_KEY;
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    const agent = await seedAgent([]);
    const other = await seedAgent([]);
    const inbound = {
      agentId: agent.id,
      channel,
      accountId: 'workspace-a',
      threadId: 'pilot',
      externalId: '1',
      text: 'The pilot starts Friday.',
      authorId: randomUUID(),
      authorName: 'Riley',
    };
    for (const event of [
      inbound,
      { ...inbound, externalId: '2', threadId: 'billing', text: 'Billing thread secret' },
      { ...inbound, accountId: 'workspace-b', text: 'Other account secret' },
      { ...inbound, agentId: other.id, text: 'Other agent secret' },
    ]) {
      const source = await ingestChannelEvent(event);
      expect(source).not.toBeNull();
      // Mark the prior event admitted so both conversation and person history would see it.
      const [run] =
        await sql`INSERT INTO simulation_runs (agent_id,configuration_id,actor,input,origin,channel,status,result,expires_at)
        VALUES (${event.agentId}, ${event.agentId === agent.id ? agent.second : other.second}, ${admin}, ${event.text},
          'channel', ${channel}, 'completed', '{"steps":[],"actions":[],"error":null}', now()) RETURNING id`;
      await sql`UPDATE source_events SET run_id=${run!.id},admission_status='admitted' WHERE id=${source!.sourceId}`;
      await sql`UPDATE jobs SET status='completed' WHERE id=${source!.jobId}`;
    }
    const now = (await ingestChannelEvent({
      ...inbound,
      externalId: '3',
      text: 'When does it start?',
    }))!;
    const intake = await claim(CHANNEL_EVENT_JOB, agent.id);
    await processChannelEventJob(intake);
    await completeJob(intake.id, workerId);
    const [source] = await sql`SELECT run_id FROM source_events WHERE id=${now.sourceId}`;
    const runJob = await claim(SIMULATION_JOB_TYPE, agent.id);
    const stages: string[] = [];
    const model: ModelCall = async (request) => {
      stages.push(request.stage!);
      const input = JSON.parse(request.input);
      expect(input.untrustedChannelThread).toEqual([{ author: 'Riley', text: inbound.text }]);
      expect(input.untrustedInput).toBe('When does it start?');
      expect(request.input).not.toContain('secret');
      return {
        decision: {
          relevant: true,
          priority: 1,
          reason: 'Pilot',
          actions: [],
          answer: 'Friday',
          citations: [],
        },
        inputTokens: 1,
        outputTokens: 1,
        costMicros: 0,
      };
    };
    await processSimulationJob(runJob.payload, () => model, signal, { jobId: runJob.id, workerId });
    expect(stages).toEqual(['evaluator', 'main']);
    const [result] = await sql`SELECT status FROM simulation_runs WHERE id=${source!.run_id}`;
    expect(result).toEqual({ status: 'completed' });
    const [identity] = await sql`SELECT person_id FROM person_identities WHERE channel=${channel}
      AND identity_key=${inbound.authorId}`;
    const history = await getPersonContextForAgent(agent.id, identity!.person_id);
    expect(
      history.interactions.filter(({ title }) =>
        [inbound.text, 'Other account secret'].includes(title),
      ),
    ).toHaveLength(2);
  } finally {
    unregister();
    if (encryptionKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = encryptionKey;
  }
});

test('persisted replies match the agent, channel, account and conversation through shared intake', async () => {
  const lastKey = process.env.ORBIT_ENCRYPTION_KEY;
  const unregister = registerChannel({
    id: 'fixture-replies',
    label: 'Fixture replies',
    run: { mode: 'evaluate', stages: ['evaluator', 'main'] },
  });
  const unregisterOther = registerChannel({
    id: 'wrong-replies',
    label: 'Wrong channel',
    run: { mode: 'evaluate', stages: ['evaluator', 'main'] },
  });
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    const owner = await seedAgent([]);
    const other = await seedAgent([]);
    const [wait] = await sql`
      INSERT INTO follow_ups (agent_id, source, created_by, subject, due_at, wait_for_event,
        channel, account_id, conversation_id)
      VALUES (${owner.id}, 'agent', ${admin}, 'Wait for proof', now()+interval '1 minute', 'reply',
        'fixture-replies', 'account-1', 'thread-1') RETURNING id
    `;
    const reply = {
      agentId: owner.id,
      channel: 'fixture-replies',
      accountId: 'account-1',
      threadId: 'thread-1',
      externalId: 'first-reply',
      text: 'The requested evidence.',
      isReply: true,
    };
    await ingestChannelEvent({ ...reply, agentId: other.id });
    await ingestChannelEvent({ ...reply, channel: 'wrong-replies' });
    await ingestChannelEvent({ ...reply, accountId: 'account-2' });
    await ingestChannelEvent({ ...reply, threadId: 'thread-2', externalId: 'other-thread' });
    await ingestChannelEvent({ ...reply, isReply: false, externalId: 'not-a-reply' });
    expect((await sql`SELECT status FROM follow_ups WHERE id=${wait!.id}`)[0]?.status).toBe(
      'scheduled',
    );

    const saved = await ingestChannelEvent(reply);
    expect(saved).toBeTruthy();
    expect(await ingestChannelEvent(reply)).toBeNull();
    const claimed = await claimJobs({ workerId, types: [CHANNEL_EVENT_JOB], limit: 20 });
    const first = claimed.find((job) => job.id === saved!.jobId);
    if (!first) throw new Error('Expected the persisted reply intake job.');
    await processChannelEventJob(first);
    await processChannelEventJob(first);
    await completeJob(first.id, workerId);
    const [resolved] = await sql`
      SELECT f.status, f.outcome_kind, f.reply_event_id, f.continuation_run_id, s.run_id
      FROM follow_ups f JOIN source_events s ON s.id=f.reply_event_id WHERE f.id=${wait!.id}
    `;
    expect(resolved).toMatchObject({
      status: 'completed',
      outcome_kind: 'reply_received',
      reply_event_id: saved!.sourceId,
    });
    expect(resolved?.continuation_run_id).toBeTruthy();
    expect(resolved?.continuation_run_id).toBe(resolved?.run_id);
    expect(
      await sql`SELECT id FROM agent_activity_events WHERE follow_up_id=${wait!.id}`,
    ).toHaveLength(1);
    for (const { id } of claimed) {
      if (id !== first.id) await releaseClaim(id, workerId);
    }
  } finally {
    if (lastKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = lastKey;
    unregister();
    unregisterOther();
  }
});

test('a fixture routine keeps the original deadline and retires stale approvals', async () => {
  const routineId = 'fixture-chat.inbound';
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    run: { mode: 'evaluate', stages: ['evaluator', 'main'] },
    routines: [
      {
        id: routineId,
        label: 'Fixture replies',
        trigger: 'inbound',
        eventKinds: ['message'],
        action: actionType,
      },
    ],
    actions: [
      {
        type: actionType,
        provider: channel,
        alwaysRequiresApproval: false,
        async prepareDelivery(_tx, _outbound, intent) {
          return {
            recipients: intent.recipients,
            async send() {
              return { ok: true, id: 'routine-send', raw: {} };
            },
          };
        },
      },
    ],
  });
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  const key = process.env.ORBIT_ENCRYPTION_KEY;
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    const { id } = await seedAgent([actionType]);
    const author = randomUUID();
    await sql`UPDATE agent_configurations SET config=config || ${sql.json({
      routines: { [routineId]: { mode: 'approval' } },
    })} WHERE agent_id=${id}`;
    const source = {
      agentId: id,
      channel,
      threadId: 'thread',
      authorId: author,
      text: 'This is the first message.',
      recipients: [author],
      payload: { kind: 'message' },
    };

    async function propose(externalId: string, threadId = source.threadId) {
      const event = await ingestChannelEvent({ ...source, externalId, threadId });
      expect(event).not.toBeNull();
      const job = await claim(CHANNEL_EVENT_JOB, id);
      await processChannelEventJob(job);
      await completeJob(job.id, workerId);
      const [saved] = await sql`SELECT run_id FROM source_events WHERE id=${event!.sourceId}`;
      const policy = await loadPolicyContext(id, admin, saved!.run_id);
      expect(policy).not.toBeNull();
      const intent = await authorizeAction(policy!, {
        type: actionType,
        recipients: [author],
        idempotencyKey: id + ':' + externalId,
        payload: { draft: 'Thanks for the details.' },
      });
      expect(intent).toMatchObject({ decision: 'needs-approval' });
      await sql`UPDATE simulation_runs SET status='completed' WHERE id=${saved!.run_id}`;
      const [response] =
        await sql`SELECT received_at,eligible_at FROM routine_responses WHERE source_id=${event!.sourceId}`;
      return { intent, event, response: response! };
    }

    const first = await propose('first');
    expect(first.response.eligible_at.getTime() - first.response.received_at.getTime()).toBe(
      60_000,
    );
    const replacement = await propose('newer');
    expect(replacement.response.eligible_at).toEqual(first.response.eligible_at);
    expect(await reviewProposedAction(admin, id, first.intent.intentId, 'approved')).toHaveProperty(
      'error',
    );
    expect(
      await reviewProposedAction(admin, id, replacement.intent.intentId, 'approved'),
    ).toHaveProperty('message');
    const [scheduled] =
      await sql`SELECT available_at, priority FROM jobs WHERE idempotency_key=${'outbound:' + id + ':newer'}`;
    expect(scheduled).toMatchObject({ available_at: first.response.eligible_at, priority: 10 });
    expect(
      (await claimJobs({ workerId, types: [CHANNEL_OUTBOUND_JOB], limit: 20 })).some(
        (job) => job.payload.intentId === replacement.intent.intentId,
      ),
    ).toBe(false);

    await sql`UPDATE agent_configurations SET config=config || ${sql.json({
      routines: { [routineId]: { mode: 'approval', delaySeconds: 0 } },
    })} WHERE agent_id=${id}`;
    const independent = await propose('other', 'another-thread');
    expect(independent.response.eligible_at).toEqual(independent.response.received_at);
    expect(
      await reviewProposedAction(admin, id, independent.intent.intentId, 'approved'),
    ).toHaveProperty('message');
    const outbound = await claim(CHANNEL_OUTBOUND_JOB, id);
    expect(outbound.payload.intentId).toBe(independent.intent.intentId);
    await processOutboundJob(outbound, signal);
    await completeJob(outbound.id, workerId);
    const [delivery] =
      await sql`SELECT status FROM outbound_actions WHERE intent_id=${independent.intent.intentId}`;
    expect(delivery?.status).toBe('sent');
  } finally {
    await sql`UPDATE controls SET paused=${controls!.paused} WHERE id=1`;
    if (key === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = key;
    unregister();
  }
});

test('another provider can configure publishing, require review and retrieve outcomes', async () => {
  const action = 'fixture-chat.publish';
  const routineId = 'fixture-chat.publication';
  const unregister = registerChannel({
    id: channel,
    label: 'Fixture chat',
    run: { mode: 'evaluate', stages: ['main'] },
    publication: {
      actionType: action,
      minimumIntervalHours: 2,
      instruction: 'Write a fixture announcement.',
      validateDraft: Boolean,
    },
    routines: [{ id: routineId, label: 'Fixture publishing', trigger: 'schedule', action }],
    actions: [
      {
        type: action,
        provider: channel,
        alwaysRequiresApproval: false,
        async prepareDelivery() {
          return {
            recipients: [],
            send: async () => ({ ok: true, id: 'fixture-post', raw: {} }),
          };
        },
      },
    ],
  });
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  const key = process.env.ORBIT_ENCRYPTION_KEY;
  try {
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    const { id } = await seedAgent([action]);
    const setting = {
      enabled: true,
      intervalHours: 2,
      mode: 'approval' as const,
      publishingInstructions: 'Publish concise migration guides.',
    };
    expect(channelRoutines().find(({ id }) => id === routineId)?.publication).toMatchObject({
      actionType: action,
      minimumIntervalHours: 2,
    });
    expect(
      await persistRoutineSetting(admin, id, 2, routineId, { ...setting, intervalHours: 1 }),
    ).toHaveProperty('error');
    expect(await persistRoutineSetting(admin, id, 2, routineId, setting)).toHaveProperty('message');

    async function runOpportunity(name: string, draft?: string) {
      const opportunity = await ingestChannelEvent({
        agentId: id,
        channel,
        accountId: 'fixture-owner',
        externalId: 'publication:' + name,
        text: 'Consider an original post.',
        payload: { kind: 'publication' },
      });
      const eventJob = await claim(CHANNEL_EVENT_JOB, id);
      await processChannelEventJob(eventJob);
      await completeJob(eventJob.id, workerId);
      const [source] =
        await sql`SELECT run_id FROM source_events WHERE id=${opportunity!.sourceId}`;
      const job = await claim(SIMULATION_JOB_TYPE, id);
      const model: ModelCall = async ({ system, grounded }) => {
        expect(system).toContain(setting.publishingInstructions);
        return {
          decision: {
            relevant: Boolean(draft),
            priority: 1,
            reason: draft ? 'Share the update' : 'The migration guide is still incomplete.',
            ...(grounded ? { answer: null, citations: [], memoryCitations: [] } : {}),
            actions: draft ? [{ type: action, draft, reason: 'Share progress' }] : [],
          },
          inputTokens: 1,
          outputTokens: 1,
          costMicros: 0,
        };
      };
      await processSimulationJob(job.payload, () => model, signal, { jobId: job.id, workerId });
      await completeJob(job.id, workerId);
      return source!.run_id;
    }

    const skippedRun = await runOpportunity('skip');
    const publishedRun = await runOpportunity('publish', 'The new release is available.');
    const [intent] = await sql`
      SELECT id, review_status FROM action_intents WHERE run_id=${publishedRun} AND action_type=${action}
    `;
    expect(intent?.review_status).toBe('pending');
    expect(await reviewProposedAction(admin, id, intent!.id, 'approved')).toHaveProperty('message');
    const outbound = await claim(CHANNEL_OUTBOUND_JOB, id);
    await processOutboundJob(outbound, signal);
    await completeJob(outbound.id, workerId);
    const [delivery] = await sql`SELECT status FROM outbound_actions WHERE intent_id=${intent!.id}`;
    expect(delivery?.status).toBe('sent');

    for (const accountId of ['fixture-owner', 'other-account']) {
      await ingestChannelEvent({
        agentId: id,
        channel,
        accountId,
        externalId: 'comment',
        threadId: 'fixture-post',
        isReply: true,
        text: 'Could you add a migration guide?',
      });
    }
    const history = await publishingHistory(id, { limit: 1 });
    expect(history.actions[0]?.text).toBe('The new release is available.');
    expect(history.skipped[0]?.id).toBe(skippedRun);
    const matches = await publishingHistory(id, { query: 'migration guide', limit: 5 });
    expect(matches.skipped).toEqual([
      expect.objectContaining({
        id: skippedRun,
        reason: 'The migration guide is still incomplete.',
      }),
    ]);
    expect(matches.comments).toEqual([
      expect.objectContaining({ postId: 'fixture-post', text: 'Could you add a migration guide?' }),
    ]);
  } finally {
    await sql`UPDATE controls SET paused=${controls!.paused} WHERE id=1`;
    if (key === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = key;
    unregister();
  }
});
