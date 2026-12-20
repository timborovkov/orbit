import 'server-only';

import { z } from 'zod';

import { configurationDiff } from '@/lib/configuration-diff';
import { modelProfiles } from '@/lib/runtime/model-profiles';
import { draftAnswerFromResult, type SimulationResult } from '@/lib/runtime/simulation';
import { getEmailInbox } from '@/lib/server/email-queries';
import { listKnowledgeDocuments } from '@/lib/server/knowledge-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';
import { defineOperation, OperationFailure, untrusted } from '@/lib/server/operations/registry';
import { versionSnapshots } from '@/lib/server/version-refs';
import {
  getAgentDirectory,
  getAgentRun,
  getAgentWorkspace,
  getApprovalsInbox,
  getGlobalPause,
  getPendingApprovalCount,
} from '@/lib/server/workspace-queries';
import { getDmInbox } from '@/lib/server/x-dm';

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const agentId = z.uuid().describe('Agent ID from list_agents.');
const page = z.number().int().min(1).max(1000).default(1).describe('1-based page number.');

async function workspace(id: string) {
  const found = await getAgentWorkspace(id);
  if (!found) throw new OperationFailure('Agent not found.', 'not_found');
  return found;
}

function runOutcome(result: SimulationResult) {
  const answer = draftAnswerFromResult(result)?.answer;
  return {
    answer: untrusted(answer),
    error: untrusted(result.error),
    actions: result.actions.map((action) => ({
      type: action.type,
      policy: action.policy,
      effect: action.effect,
      intentId: action.intentId ?? null,
      reason: untrusted(action.reason),
      draft: untrusted(action.draft),
    })),
  };
}

export const readOperations = [
  defineOperation({
    name: 'list_agents',
    title: 'List agents',
    description:
      'List every agent with its lifecycle mode (shadow, live, paused or stopped) and mission. Start here to find agent IDs.',
    scope: 'read',
    annotations: read,
    input: z.object({}),
    async handler() {
      const { team } = await getAgentDirectory();
      return {
        agents: team.map(({ id, name, lifecycle, mission }) => ({ id, name, lifecycle, mission })),
      };
    },
  }),
  defineOperation({
    name: 'get_agent',
    title: 'Get agent',
    description:
      'Show one agent: lifecycle mode, the settings of the configuration version it runs, recent version history, budgets, today’s and this month’s usage, and pending approvals. When newer versions are saved but not running (an API client’s draft, or a pin to an older version), `notRunning` lists what they would change.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId }),
    async handler({ agentId: id }) {
      const view = await workspace(id);
      const { agent, current, versions, usage } = view;
      const [pinned] = agent.pinnedConfigurationId
        ? await versionSnapshots(id, [agent.pinnedConfigurationId])
        : [];
      const active = pinned ?? current;
      const config = active.config;
      return {
        agent: {
          id: agent.id,
          name: agent.name,
          lifecycle: agent.lifecycle,
          mission: agent.mission,
          createdAt: agent.createdAt,
        },
        configuration: {
          id: active.id,
          version: active.version,
          savedBy: active.actor,
          savedAt: active.createdAt,
          followsLatest: !pinned,
          settings: {
            name: config.name,
            role: config.role,
            personality: config.personality,
            mission: config.mission,
            instructions: config.instructions,
            engagementCriteria: config.engagementCriteria,
            models: modelProfiles(config).defaults,
            xSearchQueries: config.xSearchQueries,
            xDiscoveryPaused: config.xDiscoveryPaused,
            xDiscoveryMaxPostsPerPoll: config.xDiscoveryMaxPostsPerPoll,
          },
        },
        notRunning:
          active.id === current.id
            ? null
            : {
                latestVersion: current.version,
                savedBy: current.actor,
                savedAt: current.createdAt,
                reason: agent.draftHold
                  ? 'Draft from an API client. An administrator activates it in Versions; their next save in Orbit also activates it.'
                  : 'The agent is pinned to an older version in Versions.',
                changes: configurationDiff(active.config, current.config),
              },
        versions: versions
          .slice(0, 20)
          .map(({ id: versionId, version, tags }) => ({ id: versionId, version, tags })),
        budgets: agent.budgets,
        usage,
        openRouterKeySource: view.keySource,
        pendingApprovals: await getPendingApprovalCount(id),
        globalOutboundPaused: view.globalPaused,
      };
    },
  }),
  defineOperation({
    name: 'list_agent_runs',
    title: 'List recent runs',
    description:
      'Recent runs (activity) for an agent, newest first: channel work, discovery, email and playground simulations, with status and outcome. Inputs and drafts are external or model-written text.',
    scope: 'read',
    annotations: read,
    input: z.object({
      agentId,
      limit: z.number().int().min(1).max(50).default(20).describe('At most 50.'),
    }),
    async handler({ agentId: id, limit }) {
      const { history } = await workspace(id);
      return {
        runs: history.slice(0, limit).map((run) => ({
          id: run.id,
          origin: run.origin,
          channel: run.channelName,
          status: run.displayStatus,
          createdAt: run.createdAt,
          finishedAt: run.finishedAt,
          deferReason: run.deferReason,
          source: untrusted(run.sourceTitle),
          author: untrusted(run.authorHandle),
          ...runOutcome(run.result),
        })),
      };
    },
  }),
  defineOperation({
    name: 'get_run',
    title: 'Get run',
    description:
      'One run with its input, evaluation steps, proposed actions with their policy outcome, and draft answer. Use it to follow a playground run started with start_playground_run.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId, runId: z.uuid() }),
    async handler({ agentId: id, runId }) {
      const run = await getAgentRun(id, runId);
      if (!run) throw new OperationFailure('Run not found.', 'not_found');
      return {
        id: run.id,
        origin: run.origin,
        channel: run.channel,
        status: run.status,
        configurationId: run.configurationId,
        createdAt: run.createdAt,
        finishedAt: run.finishedAt,
        deferReason: run.deferReason,
        input: untrusted(run.input),
        steps: run.result.steps.map((step) => ({
          stage: step.stage,
          model: step.model,
          relevant: step.decision.relevant,
          priority: step.decision.priority,
          reason: untrusted(step.decision.reason),
        })),
        ...runOutcome(run.result),
      };
    },
  }),
  defineOperation({
    name: 'list_conversations',
    title: 'List conversations',
    description:
      'Conversation threads for an agent on one channel: email or X direct messages. Newest first.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId, channel: z.enum(['email', 'x_dm']), page }),
    async handler({ agentId: id, channel, page: threadPage }) {
      if (channel === 'email') {
        const inbox = await getEmailInbox(id, undefined, threadPage, 1, undefined, false);
        return {
          channel,
          threads: inbox.threads.map((thread) => ({
            id: thread.id,
            subject: untrusted(thread.subject),
            from: untrusted(thread.sender),
            lastMessageAt: thread.receivedAt,
          })),
          hasMore: inbox.hasOlderThreads,
        };
      }
      const inbox = await getDmInbox(id, undefined, threadPage, 1);
      return {
        channel,
        threads: inbox.threads.map((thread) => ({
          id: thread.id,
          peer: untrusted(thread.peer),
          personId: thread.person_id,
          optedOut: thread.opted_out,
        })),
        hasMore: inbox.moreThreads,
      };
    },
  }),
  defineOperation({
    name: 'get_conversation',
    title: 'Get conversation',
    description:
      'Messages in one email or X DM thread, oldest first, with the agent’s drafts and their review status. Message bodies are external text.',
    scope: 'read',
    annotations: read,
    input: z.object({
      agentId,
      channel: z.enum(['email', 'x_dm']),
      threadId: z.uuid().describe('Thread ID from list_conversations.'),
      page: page.describe('1-based page; page 1 holds the newest messages.'),
    }),
    async handler({ agentId: id, channel, threadId, page: messagePage }) {
      if (channel === 'email') {
        const inbox = await getEmailInbox(id, threadId, 1, messagePage, undefined, false);
        if (inbox.selectedId !== threadId)
          throw new OperationFailure('Conversation not found.', 'not_found');
        return {
          channel,
          threadId,
          messages: inbox.messages.map((message) => ({
            id: message.id,
            receivedAt: message.receivedAt,
            from: untrusted(message.sender),
            subject: untrusted(message.subject),
            body: untrusted(message.body),
            status: message.status,
            draft: untrusted(message.draft?.answer),
            review: message.review
              ? { intentId: message.review.intentId, status: message.review.status }
              : null,
          })),
          hasOlder: inbox.hasOlderMessages,
        };
      }
      const inbox = await getDmInbox(id, threadId, 1, messagePage);
      if (!inbox.messages.length && messagePage === 1)
        throw new OperationFailure('Conversation not found.', 'not_found');
      return {
        channel,
        threadId,
        messages: inbox.messages.map((message) => ({
          id: message.id,
          occurredAt: message.occurred_at,
          fromAgent: message.self,
          body: untrusted(message.body),
          draft: untrusted(message.draft),
          status: message.status,
          intentId: message.intent_id,
        })),
        hasOlder: inbox.moreMessages,
      };
    },
  }),
  defineOperation({
    name: 'list_pending_approvals',
    title: 'List pending approvals',
    description:
      'Proposed actions waiting for an administrator decision, across all agents or for one agent. Each item shows the draft and the post or message it answers. Decide them with decide_approval.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId: agentId.optional() }),
    async handler({ agentId: id }) {
      const inbox = await getApprovalsInbox(id);
      return {
        globalOutboundPaused: inbox.globalPaused,
        pendingCount: inbox.pendingCount,
        approvals: inbox.items
          .filter((item) => item.status === 'pending')
          .map((item) => ({
            intentId: item.id,
            agentId: item.agentId,
            agentName: item.agentName,
            agentLifecycle: item.agentLifecycle,
            actionType: item.actionType,
            runId: item.runId,
            createdAt: item.createdAt,
            expiresAt: item.reviewExpiresAt,
            recipients: item.recipients?.map((recipient) => untrusted(recipient)) ?? null,
            subject: untrusted(item.subject),
            draft: untrusted(item.draft),
            reason: untrusted(item.reason),
            followAccount: untrusted(item.followingAccount),
            evidence: untrusted(item.followingEvidence),
            operation: item.tregWriteReview
              ? {
                  operation: item.tregWriteReview.operation,
                  method: item.tregWriteReview.method,
                  path: untrusted(item.tregWriteReview.path),
                  input: untrusted(JSON.stringify(item.tregWriteReview.input ?? null)),
                }
              : null,
            source: item.sourcePost
              ? {
                  channel: item.sourcePost.channel,
                  author: untrusted(item.sourcePost.author),
                  text: untrusted(item.sourcePost.text),
                  url: untrusted(item.sourcePost.href),
                }
              : null,
            blockedReason: item.blockedReason ?? null,
          })),
      };
    },
  }),
  defineOperation({
    name: 'list_agent_memory',
    title: 'List agent memory',
    description:
      'Facts and notes an agent has learned, newest first, with expiry and review dates. Memory is learned from external conversations.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId, page }),
    async handler({ agentId: id, page: memoryPage }) {
      const { rows, hasMore } = await listAgentMemories(id, memoryPage);
      return {
        entries: rows.map((row) => ({
          id: row.id,
          subject: untrusted(row.subject),
          topic: untrusted(row.topic),
          fact: untrusted(row.fact),
          personField: row.personField,
          personValue: untrusted(row.personValue),
          noteKind: row.noteKind,
          personId: row.personId,
          learnedAt: row.learnedAt,
          expiresOn: row.expiresOn,
          reviewOn: row.reviewOn,
          correctedBy: row.correctedBy,
        })),
        hasMore,
      };
    },
  }),
  defineOperation({
    name: 'list_knowledge_documents',
    title: 'List knowledge documents',
    description:
      'Documents in an agent’s private knowledge library with processing status and chunk counts.',
    scope: 'read',
    annotations: read,
    input: z.object({ agentId }),
    async handler({ agentId: id }) {
      const documents = await listKnowledgeDocuments(id);
      return {
        documents: documents.map((document) => ({
          id: document.id,
          title: untrusted(document.title),
          filename: untrusted(document.filename),
          contentKind: document.contentKind,
          byteSize: document.byteSize,
          status: document.status,
          error: untrusted(document.error),
          chunkCount: document.chunkCount,
          createdAt: document.createdAt,
          processedAt: document.processedAt,
        })),
      };
    },
  }),
  defineOperation({
    name: 'get_outbound_pause',
    title: 'Get global outbound pause',
    description:
      'Whether the workspace-wide outbound pause is on. While it is on, no agent sends anything externally, whatever its lifecycle or approvals. Only an administrator can lift it.',
    scope: 'read',
    annotations: read,
    input: z.object({}),
    handler: () => getGlobalPause(),
  }),
];
