import { and, eq, inArray } from 'drizzle-orm';

import { type Cadence, nextOccurrence } from '@/lib/runtime/schedules/cadence';
import {
  agentSchedules,
  agentSessions,
  sessionEntries,
  sessionInbox,
  sessionToolCalls,
} from '@/lib/schema';
import { demoTime } from '@/lib/seed/clock';
import {
  DEMO_ACTOR,
  DEMO_AGENTS,
  DEMO_CONFIGS,
  DEMO_MISSIONS,
  DEMO_SCHEDULES,
} from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

const HOUR = 60 * 60 * 1000;
const weekly: Cadence = { every: 'week', days: [1], time: '09:00' };

/** The ongoing work of John, who practises, and Sarah, who is live. Maya is paused and has none. */
export const missionModule: SeedModule = {
  name: 'mission',
  async apply({ tx, now }) {
    const hours = (count: number) => demoTime(now, count * HOUR);
    const owners = [DEMO_AGENTS.john, DEMO_AGENTS.sarah];
    // A worker may have continued them since the last seed.
    await tx.delete(agentSchedules).where(inArray(agentSchedules.agentId, owners));
    await tx
      .delete(agentSessions)
      .where(and(inArray(agentSessions.agentId, owners), eq(agentSessions.kind, 'mission')));

    await tx.insert(agentSessions).values([
      {
        id: DEMO_MISSIONS.john,
        agentId: DEMO_AGENTS.john,
        configurationId: DEMO_CONFIGS.johnV2,
        kind: 'mission',
        simulated: false,
        status: 'sleeping',
        objective:
          'Represent Acme Worklog, discover potential customers, and arrange demos with a human.',
        plan: '1. Look for founders who ask about time tracking (daily).\n2. Offer a demo only after they describe a real problem.\n3. Check whether the demo call was booked.',
        notes: 'Short answers that start with a question get more replies than links.',
        nextSeq: 5,
        wakeAt: hours(3),
        wakeReason: 'look for new conversations about time tracking',
        spendMicros: 42_000,
        actor: DEMO_ACTOR,
        createdAt: hours(-72),
        updatedAt: hours(-1),
      },
      {
        id: DEMO_MISSIONS.sarah,
        agentId: DEMO_AGENTS.sarah,
        configurationId: DEMO_CONFIGS.sarahV2,
        kind: 'mission',
        simulated: false,
        status: 'sleeping',
        objective: 'Answer product questions, troubleshoot safely, and escalate when needed.',
        plan: 'Answer new mail. Check the billing dispute again tomorrow.',
        wakeAt: hours(20),
        wakeReason: 'check the billing dispute again',
        actor: DEMO_ACTOR,
        createdAt: hours(-72),
        updatedAt: hours(-2),
      },
    ]);
    await tx.insert(sessionEntries).values([
      {
        sessionId: DEMO_MISSIONS.john,
        seq: 1,
        kind: 'events',
        message: { role: 'user', content: 'Focus on small teams this week.' },
        createdAt: hours(-2),
      },
      {
        sessionId: DEMO_MISSIONS.john,
        seq: 2,
        kind: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: 'Small teams it is. I will put that in my plan.' },
            {
              type: 'tool-call',
              toolCallId: 'demo-plan',
              toolName: 'update_plan',
              input: { plan: 'Look for founders of small teams.' },
            },
          ],
        },
        createdAt: hours(-2),
      },
      {
        sessionId: DEMO_MISSIONS.john,
        seq: 3,
        kind: 'tools',
        message: {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'demo-plan',
              toolName: 'update_plan',
              output: { type: 'json', value: { saved: true } },
            },
          ],
        },
        createdAt: hours(-2),
      },
      {
        sessionId: DEMO_MISSIONS.john,
        seq: 4,
        kind: 'assistant',
        message: {
          role: 'assistant',
          content: 'Nothing new is worth joining right now. I look again this afternoon.',
        },
        createdAt: hours(-1),
      },
    ]);
    await tx.insert(sessionToolCalls).values({
      sessionId: DEMO_MISSIONS.john,
      seq: 2,
      position: 0,
      callId: 'demo-plan',
      tool: 'update_plan',
      input: { plan: 'Look for founders of small teams.' },
      status: 'done',
      output: { result: { saved: true } },
    });
    await tx.insert(sessionInbox).values([
      {
        sessionId: DEMO_MISSIONS.john,
        key: 'orbit-demo:focus',
        source: 'administrator',
        type: 'message',
        body: 'Focus on small teams this week.',
        createdAt: hours(-2),
        deliveredSeq: 1,
      },
      {
        sessionId: DEMO_MISSIONS.john,
        key: 'orbit-demo:pricing',
        source: 'administrator',
        type: 'message',
        body: 'The new pricing page is online. Read it before you mention prices.',
        createdAt: now,
      },
    ]);
    await tx.insert(agentSchedules).values([
      {
        id: DEMO_SCHEDULES.johnDemo,
        agentId: DEMO_AGENTS.john,
        owner: 'agent',
        text: 'Check whether the discovery call was booked.',
        nextAt: hours(48),
        createdBy: DEMO_ACTOR,
      },
      {
        id: DEMO_SCHEDULES.johnReview,
        agentId: DEMO_AGENTS.john,
        owner: 'administrator',
        text: 'Review last week’s conversations and write down what worked.',
        cadence: weekly,
        nextAt: nextOccurrence(weekly, now, 'UTC'),
        createdBy: DEMO_ACTOR,
      },
      {
        id: DEMO_SCHEDULES.sarahBilling,
        agentId: DEMO_AGENTS.sarah,
        owner: 'agent',
        text: 'Check the billing dispute again.',
        nextAt: hours(20),
        createdBy: DEMO_ACTOR,
      },
    ]);
  },
};
