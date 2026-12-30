import { z } from 'zod';

import { db } from '@/lib/db';
import { observedProfiles } from '@/lib/runtime/introductions/profiles';
import {
  introductionProgress,
  type Match,
  recordProposal,
} from '@/lib/runtime/introductions/propose';
import { loadIntroductionRecipient } from '@/lib/runtime/introductions/recipient';
import {
  introductionBlurb,
  introductionRationale,
  PEOPLE_INTRODUCE,
  PEOPLE_SEARCH,
} from '@/lib/runtime/introductions/types';
import { inEvaluation, sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';

const search = sessionTool({
  name: 'search_people',
  description:
    'Find people you have heard from by name, with their People IDs. An empty query lists the most recent.',
  effect: 'read',
  input: z.object({ query: z.string().trim().max(120).default('') }),
  action: () => ({ type: PEOPLE_SEARCH }),
  execute: async ({ query }, { session }) => ({
    result: {
      untrustedResults: (await observedProfiles(db(), session.agentId, { query })).map(
        ({ personId, name }) => ({ personId, name }),
      ),
    },
  }),
});

const person = z.uuid().describe('A People ID, or the ID of a message or post this person wrote.');
const process =
  'This contacts nobody. Ask each person yourself, in your own conversation with them, whether they agree to the exact email shown by check_introductions. An administrator records their answers from what they write, and approves the email before Orbit sends it. Blurbs are read by the other person: leave out contact details and anything told to you in private.';

const propose = (assignment: { id: string; name: string } | null) => {
  const name = 'propose_introduction';
  const action = () => ({ type: PEOPLE_INTRODUCE, introductionAssignmentId: assignment?.id });
  if (assignment)
    return sessionTool({
      name,
      description: `Propose to introduce someone you know to ${assignment.name}. ${process}`,
      effect: 'write',
      action,
      input: z.object({
        person,
        personBlurb: introductionBlurb.describe(`Who this person is, for ${assignment.name}.`),
        recipientBlurb: introductionBlurb.describe(`Who ${assignment.name} is, for this person.`),
        rationale: introductionRationale.describe('Why they should meet, for the administrator.'),
      }),
      execute: async ({ person, personBlurb, recipientBlurb, rationale }, run) => ({
        result: await recordProposal(run, assignment.id, {
          first: { person, blurb: personBlurb },
          second: { person: null, blurb: recipientBlurb },
          rationale,
        }),
      }),
    });
  const party: z.ZodType<Match> = z.object({ person, blurb: introductionBlurb });
  return sessionTool({
    name,
    description: `Propose to introduce two people you know to each other. ${process}`,
    effect: 'write',
    action,
    input: z.object({
      first: party,
      second: party,
      rationale: introductionRationale.describe('Why they should meet, for the administrator.'),
    }),
    execute: async (input, run) => ({ result: await recordProposal(run, undefined, input) }),
  });
};

const check = sessionTool({
  name: 'check_introductions',
  description:
    'See where your introductions stand: who still has to agree, the exact email they agree to, the review and the delivery.',
  effect: 'internal',
  input: z.object({ introductionId: z.uuid().optional() }),
  execute: async ({ introductionId }, { session }) => ({
    result: { untrustedResults: await introductionProgress(session.agentId, introductionId) },
  }),
});

export const peopleTools: ToolSource = async ({ agent, session }) => {
  // An evaluation works from its saved case.
  if (inEvaluation(session)) return [];
  const recipient = await loadIntroductionRecipient(db(), agent.id);
  const assignment = recipient && {
    id: recipient.assignment.id,
    name: recipient.profile?.name ?? 'the recipient your administrator chose',
  };
  const introduces = Boolean(assignment) || agent.enabledTools.includes(PEOPLE_INTRODUCE);
  return [
    ...(agent.enabledTools.includes(PEOPLE_SEARCH) ? [search] : []),
    ...(introduces ? [propose(assignment), check] : []),
  ];
};
