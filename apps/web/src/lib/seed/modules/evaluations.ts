import { evaluationCases, evaluationComparisons } from '@/lib/schema';
import { seedConversation } from '@/lib/seed/conversation';
import {
  DEMO_ACTOR,
  DEMO_AGENTS,
  DEMO_CONFIGS,
  DEMO_EMAIL,
  DEMO_EVAL_CASES,
  DEMO_EVAL_COMPARISONS,
  DEMO_EVAL_SESSIONS,
  DEMO_RUNS,
} from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

/** Matches `buildEmailDraftInput` so Sarah's knowledge.search replay path can JSON.parse. */
const DEMO_SARAH_EMAIL_CASE_INPUT = JSON.stringify({
  currentMessage: {
    subject: 'Invoice history',
    body: 'Where can I find my invoices?',
    sender: 'customer@example.test',
  },
  previousMessages: [],
});

const LEAD_POST =
  'Looking for a CRM that helps founders follow up without sounding robotic. Any recommendations?';

export const evaluationsModule: SeedModule = {
  name: 'evaluations',
  async apply({ tx, now }) {
    await tx
      .insert(evaluationCases)
      .values([
        {
          id: DEMO_EVAL_CASES.johnPlayground,
          agentId: DEMO_AGENTS.john,
          title: 'Demo: inbound lead post',
          sourceKind: 'playground',
          sourceRunId: DEMO_RUNS.johnSucceeded,
          events: [{ source: 'external', type: 'test.event', body: LEAD_POST }],
          actor: DEMO_ACTOR,
          createdAt: now,
        },
        {
          id: DEMO_EVAL_CASES.sarahEmail,
          agentId: DEMO_AGENTS.sarah,
          title: 'Demo: invoice email',
          sourceKind: 'email',
          sourceEmailMessageId: DEMO_EMAIL.messageId,
          events: [{ source: 'external', type: 'email.event', body: DEMO_SARAH_EMAIL_CASE_INPUT }],
          actor: DEMO_ACTOR,
          createdAt: now,
        },
      ])
      .onConflictDoNothing();

    const answered = (id: string, configurationId: string, answer: string) =>
      seedConversation(
        tx,
        {
          id,
          agentId: DEMO_AGENTS.john,
          configurationId,
          kind: 'evaluation',
          status: 'ended',
          objective: '',
          actor: DEMO_ACTOR,
          spendMicros: 1800,
          createdAt: now,
          endedAt: now,
        },
        { key: 'case:0', source: 'external', type: 'test.event', body: LEAD_POST },
        answer,
      );
    await answered(
      DEMO_EVAL_SESSIONS.johnLeft,
      DEMO_CONFIGS.johnV1,
      'Happy to share how Orbit helps founders stay personal at scale.',
    );
    await answered(
      DEMO_EVAL_SESSIONS.johnRight,
      DEMO_CONFIGS.johnV2,
      'Orbit keeps follow-ups human. I can walk you through a short demo.',
    );

    await tx
      .insert(evaluationComparisons)
      .values({
        id: DEMO_EVAL_COMPARISONS.johnVersions,
        agentId: DEMO_AGENTS.john,
        caseId: DEMO_EVAL_CASES.johnPlayground,
        leftConfigurationId: DEMO_CONFIGS.johnV1,
        rightConfigurationId: DEMO_CONFIGS.johnV2,
        leftSessionId: DEMO_EVAL_SESSIONS.johnLeft,
        rightSessionId: DEMO_EVAL_SESSIONS.johnRight,
        status: 'completed',
        actor: DEMO_ACTOR,
        createdAt: now,
        finishedAt: now,
      })
      .onConflictDoNothing();
  },
};
