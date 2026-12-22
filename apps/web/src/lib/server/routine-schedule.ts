import 'server-only';

import { and, eq, inArray, sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { followingPost } from '@/lib/routine-plan';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { editorialRestriction } from '@/lib/runtime/x/editorial-policy';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_PUBLICATION_JOB } from '@/lib/runtime/x/types';
import { xPublicationSettings } from '@/lib/runtime/x/work';
import { audit, jobs, xReplyCredentials } from '@/lib/schema';
import { routineJobs } from '@/lib/server/routine-board';

const inactive = { error: 'The agent is paused, so nothing is planned.' };
const gone = { error: 'That time has passed or changed. Here is the current plan.' };

type PostChange = { move: Date } | { skip: true };

/** Moves or drops one planned time. The rhythm goes on from the new time. */
export async function changePlannedPost(
  actor: string,
  agentId: string,
  jobId: string,
  change: PostChange,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent || !canAcceptBackgroundWork(agent.lifecycle)) return inactive;
    const [[job], [connection]] = await Promise.all([
      tx
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.id, jobId),
            eq(jobs.type, X_PUBLICATION_JOB),
            eq(jobs.status, 'pending'),
            sql`${jobs.payload}->>'agentId' = ${agentId}`,
          ),
        )
        .for('update'),
      tx.select().from(xReplyCredentials).where(eq(xReplyCredentials.agentId, agentId)),
    ]);
    if (!job || !connection) return gone;
    if ('skip' in change && job.payload.oneOff === true) {
      await tx
        .update(jobs)
        .set({ status: 'cancelled', finishedAt: new Date(), updatedAt: new Date() })
        .where(eq(jobs.id, job.id));
      await record(tx, actor, `Dropped a planned post for ${agent.name}`);
      return { message: 'That post is dropped.' };
    }
    const settings = await xPublicationSettings(tx, connection);
    const quiet = (time: Date) =>
      settings.editorialPolicy &&
      editorialRestriction({ ...settings.editorialPolicy, spacingHours: 0 }, [], time);
    let at = 'move' in change ? change.move : followingPost(job.availableAt, settings);
    // A fixed interval can land in quiet hours, where nothing would be posted. A week of tries
    // finds the next free time, unless every one of them is quiet.
    for (let tries = 0; 'skip' in change && at && quiet(at) && tries < 168; tries++)
      at = followingPost(at, settings);
    if (!at) return gone;
    if (at.getTime() <= Date.now()) return { error: 'Choose a time in the future.' };
    if (quiet(at))
      return { error: 'That is in its quiet hours, so it would not post. Choose another time.' };
    await tx
      .update(jobs)
      .set({ availableAt: at, updatedAt: new Date() })
      .where(eq(jobs.id, job.id));
    const skipped = 'skip' in change;
    await record(
      tx,
      actor,
      `${skipped ? 'Skipped' : 'Moved'} the next post for ${agent.name}, now ${at.toISOString()}`,
    );
    return { message: skipped ? 'Skipped. The next one is planned.' : 'Moved.' };
  });
}

/** Brings the next check of a routine forward. The worker picks it up within seconds. */
export async function checkRoutineNow(
  actor: string,
  agentId: string,
  routineId: Exclude<keyof typeof routineJobs, 'x.publication'>,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent || !canAcceptBackgroundWork(agent.lifecycle)) return inactive;
    const brought = await tx
      .update(jobs)
      .set({
        availableAt: new Date(),
        updatedAt: new Date(),
        // This key names the day it was planned for, which it books again when it finishes.
        ...(routineId === followingRoutine ? { idempotencyKey: null } : {}),
      })
      .where(
        and(
          inArray(jobs.type, [...routineJobs[routineId]]),
          eq(jobs.status, 'pending'),
          sql`${jobs.payload}->>'agentId' = ${agentId}`,
        ),
      )
      .returning({ id: jobs.id });
    if (!brought.length) return { error: 'It is already checking, or this is switched off.' };
    await record(tx, actor, `Asked ${agent.name} to check now (${routineId})`);
    return { message: 'Checking now.' };
  });
}

function record(tx: Tx, actor: string, action: string) {
  return tx.insert(audit).values({ actor, action });
}
