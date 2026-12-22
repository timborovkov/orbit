import { sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import type { Tx } from '@/lib/db';
import type { JobRecord } from '@/lib/queue/types';
import type { JobHandler } from '@/lib/queue/worker';
import { WEB_CRAWL_JOB } from '@/lib/research';
import {
  continueEvaluation,
  failEvaluationsForStop,
  reconcileEvaluations,
} from '@/lib/runtime/evaluation';
import {
  finalizeFailedFollowUpJob,
  FOLLOW_UP_JOB_TYPE,
  processFollowUpJob,
  reconcileDeadFollowUpJobs,
  skipScheduledFollowUpsForLifecycle,
} from '@/lib/runtime/follow-ups/process';
import {
  processWebCrawl,
  reconcileDeadWebCrawls,
  requestCrawlCancellation,
} from '@/lib/runtime/research/crawls';
import { runSession } from '@/lib/runtime/sessions/engine';
import {
  abandonSession,
  endSessionsForStop,
  reconcileSessions,
} from '@/lib/runtime/sessions/store';
import { SESSION_JOB_TYPE } from '@/lib/runtime/sessions/types';
import { processTregResult, TREG_RESULT_JOB } from '@/lib/runtime/treg/results';

export interface PendingWorkDefinition {
  type: string;
  handle: JobHandler;
  /** Keep the job claimable during pause or stop when the provider needs cleanup. */
  keepJobForCancellation?: boolean;
  onDeadLetter: (job: JobRecord, reason: string) => Promise<void>;
  reconcile: () => Promise<unknown>;
  /** Called with the agent lock held after the generic queue cancellation. */
  finalizeLifecycle: (
    tx: Tx,
    change: {
      agentId: string;
      lifecycle: 'paused' | 'stopped';
      cancelledJobIds: readonly string[];
    },
  ) => Promise<void>;
}

export const pendingWork: readonly PendingWorkDefinition[] = [
  {
    type: SESSION_JOB_TYPE,
    async handle(job, signal) {
      await runSession(job, signal, { preview: true });
      if (typeof job.payload.sessionId === 'string')
        await continueEvaluation(job.payload.sessionId);
    },
    async onDeadLetter(job) {
      if (typeof job.payload.sessionId === 'string')
        await abandonSession(job.payload.sessionId, job.id);
    },
    async reconcile() {
      await reconcileSessions();
      await reconcileEvaluations();
    },
    async finalizeLifecycle(tx, { agentId, lifecycle }) {
      if (lifecycle !== 'stopped') return;
      await endSessionsForStop(tx, agentId);
      await failEvaluationsForStop(tx, agentId);
    },
  },
  {
    type: TREG_RESULT_JOB,
    handle: processTregResult,
    async onDeadLetter(job) {
      if (typeof job.payload.intentId !== 'string') return;
      await db().execute(
        sql`update treg_usage set result_status='unconfirmed' where intent_id=${job.payload.intentId} and result_status='pending'`,
      );
    },
    async reconcile() {
      await db().execute(
        sql`update treg_usage u set result_status='unconfirmed' from jobs j where u.result_status='pending' and j.type=${TREG_RESULT_JOB} and j.payload->>'intentId'=u.intent_id::text and j.status in ('dead','cancelled')`,
      );
    },
    async finalizeLifecycle(tx, { agentId }) {
      await tx.execute(
        sql`update treg_usage set result_status='unconfirmed' where agent_id=${agentId} and result_status='pending'`,
      );
    },
  },
  {
    type: FOLLOW_UP_JOB_TYPE,
    handle: processFollowUpJob,
    onDeadLetter: (job, reason) =>
      finalizeFailedFollowUpJob(job.payload, reason, { attempts: job.attempts }),
    reconcile: reconcileDeadFollowUpJobs,
    finalizeLifecycle: (tx, { agentId, lifecycle }) =>
      skipScheduledFollowUpsForLifecycle(agentId, lifecycle, tx),
  },
  {
    type: WEB_CRAWL_JOB,
    keepJobForCancellation: true,
    handle: (job, signal) => processWebCrawl(job, job.claimedBy ?? '', signal),
    onDeadLetter: reconcileDeadWebCrawls,
    reconcile: reconcileDeadWebCrawls,
    async finalizeLifecycle(tx, { agentId, lifecycle }) {
      await requestCrawlCancellation(
        tx,
        agentId,
        `Crawl cancellation requested because the agent was ${lifecycle}.`,
      );
    },
  },
];
