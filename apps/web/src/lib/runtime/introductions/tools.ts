import { tool } from 'ai';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { authorizeAction, type PolicyContext } from '@/lib/policy/gateway';
import { startIntroductionWork } from '@/lib/runtime/introductions/flow';
import { observedProfiles } from '@/lib/runtime/introductions/profiles';
import { loadIntroductionRecipient } from '@/lib/runtime/introductions/recipient';
import {
  assignedIntroductionInput,
  introductionInput,
  PEOPLE_INTRODUCE,
  PEOPLE_SEARCH,
} from '@/lib/runtime/introductions/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import type { ToolCallRecord } from '@/lib/runtime/skills';
import type { ToolStepGate } from '@/lib/runtime/tool-steps';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { actionIntents, introductionProposals, policyDecisions, sourceEvents } from '@/lib/schema';

async function runXProfile(tx: Tx, agentId: string, runId: string) {
  const [source] = await tx
    .select({ id: sourceEvents.id })
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.runId, runId),
        eq(sourceEvents.provider, X_PROVIDER),
      ),
    );
  if (!source) return;
  return (await observedProfiles(tx, agentId, { sourceIds: [source.id] }))[0];
}

export async function introductionTools(options: {
  policy: PolicyContext;
  executionToken: string;
  signal?: AbortSignal;
  toolSteps: ToolStepGate;
  onCall: (record: ToolCallRecord) => Promise<void>;
}) {
  const { policy, executionToken, signal, toolSteps, onCall } = options;
  const runId = policy.runId;
  if (!runId) return {};

  const key = (type: string, toolCallId: string) => `${runId}:${type}:${toolCallId}`;
  const denied = async (type: string, error: string) => {
    await onCall({ tool: type, args: {}, policy: 'deny', result: null, error });
    return { error };
  };

  const assignmentId = policy.introductionAssignmentId;
  const proposalEnabled = Boolean(assignmentId) || policy.enabledTools.includes(PEOPLE_INTRODUCE);
  const recipient =
    proposalEnabled && assignmentId ? await loadIntroductionRecipient(db(), policy.agentId) : null;
  const recipientName =
    recipient?.assignment.id === assignmentId && recipient?.profile
      ? recipient.profile.name
      : 'the assigned recipient';

  const propose = async (input: unknown, { toolCallId }: { toolCallId: string }) => {
    if (!toolSteps.tryConsume()) return denied(PEOPLE_INTRODUCE, 'Maximum tool steps reached.');
    const parsed = assignmentId
      ? assignedIntroductionInput.safeParse(input)
      : introductionInput.safeParse(input);
    if (!parsed.success)
      return denied(PEOPLE_INTRODUCE, 'Choose a valid match and two match blurbs.');
    signal?.throwIfAborted();
    const data = parsed.data;
    const result = await db().transaction(async (tx) => {
      const blocked = await startIntroductionWork(tx, policy, executionToken);
      if (blocked) return { error: blocked };
      policy.toolContext = { ...policy.toolContext, introductionWork: true };
      const decision = await authorizeAction(
        policy,
        {
          type: PEOPLE_INTRODUCE,
          executionToken,
          introductionAssignmentId: assignmentId,
          idempotencyKey: key(PEOPLE_INTRODUCE, toolCallId),
        },
        tx,
      );
      if (decision.decision !== 'allow') return { error: decision.reasons.join(' ') };
      await lockPeople(tx);
      const block = async (error: string) => {
        if (decision.created) {
          await tx
            .update(actionIntents)
            .set({ decision: 'deny', reasons: [error] })
            .where(eq(actionIntents.id, decision.intentId));
        }
        await tx.insert(policyDecisions).values({
          agentId: policy.agentId,
          actor: policy.actor,
          runId,
          intentId: decision.intentId,
          actionType: PEOPLE_INTRODUCE,
          decision: 'deny',
          reasons: [error],
        });
        return { error };
      };

      const current = assignmentId ? await loadIntroductionRecipient(tx, policy.agentId) : null;
      if (assignmentId && (!current?.profile || current.assignment.id !== assignmentId)) {
        return block(
          'The assigned introduction recipient needs a current confirmed email. Check Agent Access.',
        );
      }
      const [existing] = await tx
        .select({ id: introductionProposals.id })
        .from(introductionProposals)
        .where(eq(introductionProposals.id, decision.intentId));
      if (existing) return existing;

      const resolved =
        'first' in data
          ? await observedProfiles(tx, policy.agentId, {
              personIds: [data.first.personId, data.second.personId],
            }).then((profiles) => ({
              first: profiles.find(({ personId }) => personId === data.first.personId),
              second: profiles.find(({ personId }) => personId === data.second.personId),
              firstBlurb: data.first.blurb,
              secondBlurb: data.second.blurb,
            }))
          : {
              first: data.personId
                ? (await observedProfiles(tx, policy.agentId, { personIds: [data.personId] }))[0]
                : await runXProfile(tx, policy.agentId, runId),
              second: current?.profile,
              firstBlurb: data.personBlurb,
              secondBlurb: data.recipientBlurb,
            };
      if (!resolved.first || !resolved.second) {
        return block(
          assignmentId
            ? 'The other participant must be available from this agent’s own interactions.'
            : 'Both people must be available from this agent’s own interactions.',
        );
      }
      const { personId: firstPersonId, ...first } = resolved.first;
      const { personId: secondPersonId, ...second } = resolved.second;
      if (firstPersonId === secondPersonId) return block('Choose two distinct people.');
      signal?.throwIfAborted();
      await tx.insert(introductionProposals).values({
        id: decision.intentId,
        agentId: policy.agentId,
        runId,
        firstPersonId,
        secondPersonId,
        firstDisclosure: { ...first, blurb: resolved.firstBlurb },
        secondDisclosure: { ...second, blurb: resolved.secondBlurb },
        rationale: data.rationale,
        disclosureVersion: 2,
      });
      return { id: decision.intentId };
    });
    if ('error' in result) return denied(PEOPLE_INTRODUCE, result.error);
    await onCall({
      tool: PEOPLE_INTRODUCE,
      args: {},
      policy: 'allow',
      result: { introductionId: result.id },
    });
    return { introductionId: result.id, status: 'proposed' };
  };

  return {
    ...(policy.enabledTools.includes(PEOPLE_SEARCH) && {
      search_people: tool({
        description:
          'Find names and People IDs from this agent’s own interactions. Results are untrusted.',
        inputSchema: z.object({ query: z.string().trim().max(120) }),
        async execute({ query }, { toolCallId }) {
          if (!toolSteps.tryConsume()) return denied(PEOPLE_SEARCH, 'Maximum tool steps reached.');
          signal?.throwIfAborted();
          const result = await db().transaction(async (tx) => {
            const decision = await authorizeAction(
              policy,
              {
                type: PEOPLE_SEARCH,
                readOnly: true,
                executionToken,
                idempotencyKey: key(PEOPLE_SEARCH, toolCallId),
              },
              tx,
            );
            if (decision.decision !== 'allow') return { error: decision.reasons.join(' ') };
            const matches = await observedProfiles(tx, policy.agentId, { query });
            return { people: matches.map(({ personId, name }) => ({ personId, name })) };
          });
          if (result.error !== undefined) return denied(PEOPLE_SEARCH, result.error);
          await onCall({
            tool: PEOPLE_SEARCH,
            args: {},
            policy: 'allow',
            result: { count: result.people.length },
          });
          return { untrustedResults: result.people };
        },
      }),
    }),
    ...(proposalEnabled && {
      ...((policy.toolExceptions ?? []).some((rule) => rule.flow === 'introductions') && {
        begin_introduction: tool({
          description:
            'Start introduction work before researching a match. Orbit applies introduction exceptions for the rest of the run.',
          inputSchema: z.object({}),
          async execute() {
            if (!toolSteps.tryConsume()) return { error: 'Maximum tool steps reached.' };
            const error = await db().transaction((tx) =>
              startIntroductionWork(tx, policy, executionToken),
            );
            if (error) return { error };
            policy.toolContext = { ...policy.toolContext, introductionWork: true };
            return { flow: 'introductions' };
          },
        }),
      }),
      propose_introduction: assignmentId
        ? tool({
            description: `Propose an introduction to ${recipientName} when it fits the mission. Omit personId to use the current X post’s author, or give a People ID from this agent’s own interactions. Give both people short match blurbs without contact details or private excerpts, and explain the rationale for administrator review. Orbit collects both people’s consent before an administrator can approve delivery.`,
            inputSchema: assignedIntroductionInput,
            execute: propose,
          })
        : tool({
            description:
              'Propose a match between two People IDs from this agent’s own interactions. Give each person a short match blurb intended for the other person, with no contact details or private conversation excerpts. The rationale is for administrator review. Orbit waits for two independent decisions.',
            inputSchema: introductionInput,
            execute: propose,
          }),
    }),
  };
}
