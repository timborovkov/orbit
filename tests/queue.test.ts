import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import { closeDb, db, sqlClient } from '@/lib/db';
import {
  cancelPendingJobsForAgent,
  claimJobs,
  completeJob,
  enqueueJob,
  failJob,
  heartbeatJob,
  recoverExpiredLeases,
  releaseClaim,
} from '@/lib/queue/jobs';
import { startJobWorker } from '@/lib/queue/worker';

process.env.DATABASE_URL ??= 'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.APP_URL ??= 'http://localhost:3000';
process.env.AUTH_DISABLED ??= 'false';
process.env.ORBIT_ADMIN_EMAIL ??= 'admin@example.com';
process.env.ORBIT_ADMIN_PASSWORD ??= 'test-only-password-123456';

const prefix = `queue-test-${randomUUID()}`;

afterAll(async () => {
  await sqlClient()`DELETE FROM jobs WHERE type LIKE ${prefix + '%'}`;
  await closeDb();
});

test('claim contention uses SKIP LOCKED so two workers never share a job', async () => {
  const key = `${prefix}:contention`;
  await enqueueJob(db(), {
    type: `${prefix}.work`,
    payload: { n: 1 },
    idempotencyKey: key,
  });
  const [a, b] = await Promise.all([
    claimJobs({ workerId: `${prefix}-a`, types: [`${prefix}.work`], limit: 1 }),
    claimJobs({ workerId: `${prefix}-b`, types: [`${prefix}.work`], limit: 1 }),
  ]);
  const claimed = [...a, ...b];
  expect(claimed).toHaveLength(1);
  await completeJob(claimed[0].id, claimed[0].claimedBy!);
});

test('lease expiry recovery returns jobs to pending', async () => {
  const job = await enqueueJob(db(), {
    type: `${prefix}.lease`,
    payload: {},
    idempotencyKey: `${prefix}:lease`,
  });
  const [claimed] = await claimJobs({
    workerId: `${prefix}-lease`,
    types: [`${prefix}.lease`],
    leaseMs: 1,
  });
  expect(claimed.id).toBe(job.id);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const recovered = await recoverExpiredLeases();
  expect(recovered.length).toBeGreaterThanOrEqual(1);
  expect(recovered.every((row) => row.status === 'pending')).toBe(true);
  const again = await claimJobs({
    workerId: `${prefix}-lease-2`,
    types: [`${prefix}.lease`],
  });
  expect(again).toHaveLength(1);
  await completeJob(again[0].id, `${prefix}-lease-2`);
  expect(await heartbeatJob(job.id, `${prefix}-lease-2`)).toBe(false);
});

test('expired and replaced leases cannot acknowledge, renew, or reschedule work', async () => {
  const workerId = `${prefix}-reused-worker`;
  const type = `${prefix}.expired-ack`;
  await enqueueJob(db(), { type, payload: {} });
  const [first] = await claimJobs({ workerId, types: [type] });
  await sqlClient()`UPDATE jobs SET claim_expires_at = now() - interval '1 second' WHERE id = ${first.id}`;

  await completeJob(first.id, workerId, undefined, first);
  expect(await heartbeatJob(first.id, workerId, 30_000, undefined, first)).toBe(false);
  expect(await failJob(first.id, workerId, 'late error', undefined, first)).toBeNull();
  expect(await releaseClaim(first.id, workerId, undefined, new Date(), first)).toBeNull();
  const [second] = await claimJobs({ workerId, types: [type] });
  expect(second.attempts).toBe(first.attempts + 1);

  await completeJob(first.id, workerId, undefined, first);
  expect(await heartbeatJob(first.id, workerId, 30_000, undefined, first)).toBe(false);
  expect(await releaseClaim(first.id, workerId, undefined, new Date(), first)).toBeNull();
  expect(await heartbeatJob(second.id, workerId, 30_000, undefined, second)).toBe(true);
  await completeJob(second.id, workerId, undefined, second);
  const [row] = await sqlClient()`SELECT status, attempts FROM jobs WHERE id = ${first.id}`;
  expect(row).toMatchObject({ status: 'completed', attempts: second.attempts });
});

test('expired leases at max attempts are dead-lettered instead of reclaimed', async () => {
  const job = await enqueueJob(db(), {
    type: `${prefix}.exhausted`,
    payload: {},
    idempotencyKey: `${prefix}:exhausted`,
    maxAttempts: 1,
  });
  const [claimed] = await claimJobs({
    workerId: `${prefix}-ex`,
    types: [`${prefix}.exhausted`],
    leaseMs: 1,
  });
  expect(claimed.id).toBe(job.id);
  expect(claimed.attempts).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const recovered = await recoverExpiredLeases();
  expect(recovered.length).toBeGreaterThanOrEqual(1);
  expect(recovered.some((row) => row.id === job.id && row.status === 'dead')).toBe(true);
  const [row] = await sqlClient()`SELECT status FROM jobs WHERE id = ${job.id}`;
  expect(row.status).toBe('dead');
  expect(
    await claimJobs({ workerId: `${prefix}-ex-2`, types: [`${prefix}.exhausted`] }),
  ).toHaveLength(0);
});

test('retries with backoff and dead-letter after max attempts', async () => {
  const job = await enqueueJob(db(), {
    type: `${prefix}.retry`,
    payload: {},
    idempotencyKey: `${prefix}:retry`,
    maxAttempts: 2,
  });
  const [first] = await claimJobs({ workerId: `${prefix}-r1`, types: [`${prefix}.retry`] });
  const failed = await failJob(first.id, `${prefix}-r1`, 'boom');
  expect(failed?.status).toBe('pending');
  expect(failed!.availableAt.getTime()).toBeGreaterThan(Date.now() - 1000);
  await sqlClient()`UPDATE jobs SET available_at = now() - interval '1 second' WHERE id = ${job.id}`;
  const [second] = await claimJobs({ workerId: `${prefix}-r2`, types: [`${prefix}.retry`] });
  const dead = await failJob(second.id, `${prefix}-r2`, 'boom again');
  expect(dead?.status).toBe('dead');
});

test('idempotency keys reuse the same job row', async () => {
  const first = await enqueueJob(db(), {
    type: `${prefix}.idem`,
    payload: { a: 1 },
    idempotencyKey: `${prefix}:idem`,
  });
  const second = await enqueueJob(db(), {
    type: `${prefix}.idem`,
    payload: { a: 2 },
    idempotencyKey: `${prefix}:idem`,
  });
  expect(second.id).toBe(first.id);
  expect(second.payload).toEqual({ a: 1 });
});

test('releaseClaim returns unexecuted work to pending without burning attempts', async () => {
  const job = await enqueueJob(db(), {
    type: `${prefix}.release`,
    payload: {},
    idempotencyKey: `${prefix}:release`,
    maxAttempts: 1,
  });
  const [claimed] = await claimJobs({
    workerId: `${prefix}-release`,
    types: [`${prefix}.release`],
  });
  expect(claimed.attempts).toBe(1);
  const released = await releaseClaim(claimed.id, `${prefix}-release`);
  expect(released?.status).toBe('pending');
  expect(released?.attempts).toBe(0);
  const [row] =
    await sqlClient()`SELECT status, attempts, claimed_by FROM jobs WHERE id = ${job.id}`;
  expect(row.status).toBe('pending');
  expect(row.attempts).toBe(0);
  expect(row.claimed_by).toBeNull();
});

test('failJob does not overwrite a cancelled or reclaimed claim', async () => {
  const agentId = `${prefix}-agent-fail`;
  const job = await enqueueJob(db(), {
    type: `${prefix}.stale-fail`,
    payload: { agentId },
    idempotencyKey: `${prefix}:stale-fail`,
    maxAttempts: 3,
  });
  const [claimed] = await claimJobs({
    workerId: `${prefix}-stale`,
    types: [`${prefix}.stale-fail`],
  });
  expect(claimed.id).toBe(job.id);
  expect(await cancelPendingJobsForAgent(agentId, db(), { includeClaimed: true })).toEqual([
    job.id,
  ]);
  const failed = await failJob(claimed.id, `${prefix}-stale`, 'worker still failing');
  expect(failed).toBeNull();
  const [row] = await sqlClient()`SELECT status FROM jobs WHERE id = ${job.id}`;
  expect(row.status).toBe('cancelled');
});

test('cancelPendingJobsForAgent can exclude knowledge ingestion jobs', async () => {
  const agentId = `${prefix}-agent-knowledge-exclude`;
  const runtime = await enqueueJob(db(), {
    type: `${prefix}.runtime`,
    payload: { agentId },
    idempotencyKey: `${prefix}:runtime-exclude`,
  });
  const knowledge = await enqueueJob(db(), {
    type: 'knowledge.process',
    payload: { agentId, documentId: `${prefix}-doc` },
    idempotencyKey: `${prefix}:knowledge-exclude`,
  });

  expect(
    await cancelPendingJobsForAgent(agentId, db(), { excludeTypes: ['knowledge.process'] }),
  ).toEqual([runtime.id]);

  const [runtimeRow] = await sqlClient()`SELECT status FROM jobs WHERE id = ${runtime.id}`;
  const [knowledgeRow] = await sqlClient()`SELECT status FROM jobs WHERE id = ${knowledge.id}`;
  expect(runtimeRow.status).toBe('cancelled');
  expect(knowledgeRow.status).toBe('pending');
});

test('pause cancels pending jobs only; stop also cancels claimed jobs', async () => {
  const agentId = `${prefix}-agent-pause`;
  const pending = await enqueueJob(db(), {
    type: `${prefix}.pause-pending`,
    payload: { agentId },
    idempotencyKey: `${prefix}:pause-pending`,
  });
  const claimedJob = await enqueueJob(db(), {
    type: `${prefix}.pause-claimed`,
    payload: { agentId },
    idempotencyKey: `${prefix}:pause-claimed`,
  });
  const [claimed] = await claimJobs({
    workerId: `${prefix}-pause`,
    types: [`${prefix}.pause-claimed`],
  });
  expect(claimed.id).toBe(claimedJob.id);

  expect(await cancelPendingJobsForAgent(agentId, db())).toEqual([pending.id]);
  const [pendingRow] = await sqlClient()`SELECT status FROM jobs WHERE id = ${pending.id}`;
  const [claimedRow] =
    await sqlClient()`SELECT status, claimed_by FROM jobs WHERE id = ${claimedJob.id}`;
  expect(pendingRow.status).toBe('cancelled');
  expect(claimedRow.status).toBe('claimed');
  expect(claimedRow.claimed_by).toBe(`${prefix}-pause`);

  expect(await cancelPendingJobsForAgent(agentId, db(), { includeClaimed: true })).toEqual([
    claimedJob.id,
  ]);
  const [stoppedRow] = await sqlClient()`SELECT status FROM jobs WHERE id = ${claimedJob.id}`;
  expect(stoppedRow.status).toBe('cancelled');
});

test('worker drains in-flight work on shutdown', async () => {
  let finished = false;
  await enqueueJob(db(), {
    type: `${prefix}.shutdown`,
    payload: {},
    idempotencyKey: `${prefix}:shutdown`,
  });
  const worker = startJobWorker({
    workerId: `${prefix}-shutdown`,
    pollMs: 20,
    recoveryMs: 1000,
    leaseMs: 5000,
    handlers: {
      [`${prefix}.shutdown`]: async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        finished = true;
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  await worker.stop();
  expect(finished).toBe(true);
});

test('each lane has its own slots, and a full one holds up no other', async () => {
  const [session, delivery, other] = ['session', 'delivery', 'other'].map(
    (name) => `${prefix}.lane.${name}`,
  );
  // Long enough that a busy machine's short stall does not outlast a lease.
  const leaseMs = 2_000;
  const running = new Map<string, number>();
  const peak = new Map<string, number>();
  let finished = 0;
  let release = () => undefined as void;
  const held = new Promise<void>((resolve) => {
    release = () => {
      resolve();
    };
  });
  const track = (type: string, work: () => Promise<unknown>) => async () => {
    running.set(type, (running.get(type) ?? 0) + 1);
    peak.set(type, Math.max(peak.get(type) ?? 0, running.get(type)!));
    await work();
    running.set(type, running.get(type)! - 1);
    finished++;
  };
  for (let index = 0; index < 5; index++) await enqueueJob(db(), { type: session, payload: {} });
  const worker = startJobWorker({
    workerId: `${prefix}-lanes`,
    pollMs: 20,
    recoveryMs: 50,
    leaseMs,
    heartbeatIntervalMs: 50,
    lanes: [
      { types: [delivery], slots: 2 },
      { types: [session], slots: 3 },
    ],
    handlers: {
      [session]: track(session, () => held),
      [delivery]: track(delivery, () => Bun.sleep(10)),
      [other]: track(other, () => Bun.sleep(10)),
    },
  });
  const until = async (done: () => boolean) => {
    for (let attempt = 0; attempt < 200 && !done(); attempt++) await Bun.sleep(10);
    expect(done()).toBe(true);
  };
  await until(() => running.get(session) === 3);
  for (let index = 0; index < 3; index++) {
    await enqueueJob(db(), { type: delivery, payload: {} });
    await enqueueJob(db(), { type: other, payload: {} });
  }
  await until(() => finished === 6);
  expect(peak.get(session)).toBe(3);
  expect(peak.get(delivery)).toBeLessThanOrEqual(2);
  expect(peak.get(other)).toBe(1);

  // Longer than a lease: every running job is renewed, so none is taken back.
  await Bun.sleep(leaseMs * 1.5);
  const jobs = await sqlClient()<{ status: string; attempts: number }[]>`
    SELECT status, attempts FROM jobs WHERE type=${session}`;
  expect(jobs.filter(({ status }) => status === 'claimed')).toHaveLength(3);
  expect(jobs.every(({ attempts }) => attempts <= 1)).toBe(true);

  const stopping = worker.stop();
  await Bun.sleep(50);
  release();
  await stopping;
  expect(finished).toBe(9);
  const after = await sqlClient()<{ status: string }[]>`
    SELECT status FROM jobs WHERE type=${session} ORDER BY status`;
  expect(after.map(({ status }) => status)).toEqual([
    'completed',
    'completed',
    'completed',
    'pending',
    'pending',
  ]);
}, 15_000);
