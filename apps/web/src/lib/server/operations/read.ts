import 'server-only';

import { z } from 'zod';

import { configurationDiff } from '@/lib/configuration-diff';
import { lifecycleStates } from '@/lib/lifecycle';
import { draftAnswerFromResult, type RunResult } from '@/lib/runtime/run-history';
import { getAgent, getAgentKey, getAgentUsage } from '@/lib/server/agent-queries';
import { getApprovalsInbox, getPendingApprovalCount } from '@/lib/server/approval-queries';
import { listDoNotContact } from '@/lib/server/do-not-contact';
import { getEmailInbox } from '@/lib/server/email-queries';
import { listKnowledgeDocuments } from '@/lib/server/knowledge-queries';
import { listAgentMemories } from '@/lib/server/memory-queries';
import {
  defineOperation,
  maybeUntrusted,
  OperationFailure,
  timestamp,
  untrusted,
  untrustedText,
} from '@/lib/server/operations/registry';
import { getAgentRun, listAgentRuns } from '@/lib/server/run-queries';
import { versionSnapshots, versionSummaries } from '@/lib/server/version-refs';
import { getAgentDirectory, getGlobalPause } from '@/lib/server/workspace-queries';
import { getDmInbox } from '@/lib/server/x-dm';

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const agentId = z.uuid().describe('Agent ID from list_agents.');
const page = z.number().int().min(1).max(1000).default(1).describe('1-based page number.');

const agentSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  lifecycle: z.enum(lifecycleStates),
  archived: z
    .boolean()
    .describe('Stopped and out of the lists. An administrator restores it in Orbit.'),
  mission: z.string(),
});
const fieldChange = z.object({ field: z.string(), before: z.string(), after: z.string() });
const agentView = z.object({
  agent: agentSummary.extend({ createdAt: timestamp }),
  configuration: z.object({
    id: z.uuid(),
    version: z.number().int(),
    savedBy: z.string(),
    savedAt: timestamp,
    followsLatest: z.boolean(),
    settings: z.object({
      name: z.string(),
      role: z.string(),
      personality: z.string(),
      mission: z.string(),
      instructions: z.string(),
      engagementCriteria: z.string(),
      models: z.record(z.string(), z.looseObject({ modelId: z.string() })),
      xSearchQueries: z.array(z.string()).optional(),
      xDiscoveryPaused: z.boolean().optional(),
    }),
  }),
  notRunning: z
    .object({
      latestVersion: z.number().int(),
      savedBy: z.string(),
      savedAt: timestamp,
      reason: z.string(),
      changes: z.array(fieldChange),
    })
    .nullable(),
  versions: z.array(
    z.object({ id: z.uuid(), version: z.number().int(), tags: z.array(z.string()) }),
  ),
  budgets: z.record(z.string(), z.number().nullable()),
  usage: z.object({
    day: z.object({
      spendMicros: z.string(),
      requests: z.number(),
      outboundActions: z.number(),
      xReads: z.number(),
    }),
    month: z.object({
      spendMicros: z.string(),
      requests: z.number(),
      outboundActions: z.number(),
    }),
    activeRuns: z.number(),
  }),
  openRouterKeySource: z.enum(['agent', 'environment', 'none']),
  pendingApprovals: z.number().int(),
  globalOutboundPaused: z.boolean(),
});
const runOutcomeShape = {
  answer: maybeUntrusted,
  error: maybeUntrusted,
  actions: z.array(
    z.object({
      type: z.string(),
      policy: z.string(),
      effect: z.string(),
      intentId: z.uuid().nullable(),
      reason: maybeUntrusted,
      draft: maybeUntrusted,
    }),
  ),
};
const knowledgeDocument = z.object({
  id: z.uuid(),
  title: maybeUntrusted,
  filename: maybeUntrusted,
  contentKind: z.string(),
  byteSize: z.number().int(),
  status: z.string(),
  error: maybeUntrusted,
  chunkCount: z.number().int(),
  createdAt: timestamp,
  processedAt: timestamp.nullable(),
});

/** An agent with its newest settings; a missing agent is a not_found failure. */
export async function existingAgent(id: string) {
  const found = await getAgent(id);
  if (!found) throw new OperationFailure('Agent not found.', 'not_found');
  return found;
}

function runOutcome(result: RunResult) {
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
    http: { method: 'GET', path: '/agents' },
    output: z.object({ agents: z.array(agentSummary) }),
    input: z.object({}),
    async handler() {
      const { team, archived } = await getAgentDirectory();
      return {
        agents: [...team, ...archived].map((agent) => ({
          id: agent.id,
          name: agent.name,
          lifecycle: agent.lifecycle,
          archived: agent.archived,
          mission: agent.mission,
        })),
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
    http: { method: 'GET', path: '/agents/{agentId}' },
    output: agentView,
    input: z.object({ agentId }),
    async handler({ agentId: id }) {
      const { agent, current, globalPaused } = await existingAgent(id);
      const [versions, { usage }, { keySource }, pendingApprovals, [pinned]] = await Promise.all([
        versionSummaries(id),
        getAgentUsage(id),
        getAgentKey(id),
        getPendingApprovalCount(id),
        agent.pinnedConfigurationId ? versionSnapshots(id, [agent.pinnedConfigurationId]) : [],
      ]);
      const active = pinned ?? current;
      const config = active.config;
      return {
        agent: {
          id: agent.id,
          name: agent.name,
          lifecycle: agent.lifecycle,
          archived: agent.archivedAt !== null,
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
            models: config.models.defaults,
            xSearchQueries: config.xSearchQueries,
            xDiscoveryPaused: config.xDiscoveryPaused,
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
        openRouterKeySource: keySource,
        pendingApprovals,
        globalOutboundPaused: globalPaused,
      };
    },
  }),
  defineOperation({
    name: 'list_agent_runs',
    title: 'List recorded runs',
    description:
      'What an agent did before it worked in sessions, newest first, with status and outcome. Its current work is in get_agent_plan. Inputs and drafts are external or model-written text.',
    scope: 'read',
    annotations: read,
    http: { method: 'GET', path: '/agents/{agentId}/runs' },
    output: z.object({
      runs: z.array(
        z.object({
          id: z.uuid(),
          origin: z.string(),
          channel: z.string(),
          status: z.string(),
          createdAt: timestamp,
          finishedAt: timestamp.nullable(),
          deferReason: z.string().nullable(),
          source: maybeUntrusted,
          author: maybeUntrusted,
          ...runOutcomeShape,
        }),
      ),
    }),
    input: z.object({
      agentId,
      limit: z.number().int().min(1).max(50).default(20).describe('At most 50.'),
    }),
    async handler({ agentId: id, limit }) {
      await existingAgent(id);
      const history = await listAgentRuns(id);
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
      'One run with its input, evaluation steps, proposed actions with their policy outcome, and draft answer.',
    scope: 'read',
    annotations: read,
    http: { method: 'GET', path: '/agents/{agentId}/runs/{runId}' },
    output: z.object({
      id: z.uuid(),
      origin: z.string(),
      channel: z.string().nullable(),
      status: z.string(),
      configurationId: z.uuid().nullable(),
      createdAt: timestamp,
      finishedAt: timestamp.nullable(),
      deferReason: z.string().nullable(),
      input: maybeUntrusted,
      steps: z.array(
        z.object({
          stage: z.string(),
          model: z.string().optional(),
          relevant: z.boolean(),
          priority: z.number(),
          reason: maybeUntrusted,
        }),
      ),
      ...runOutcomeShape,
    }),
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
    http: { method: 'GET', path: '/agents/{agentId}/conversations' },
    output: z.union([
      z.object({
        channel: z.literal('email'),
        threads: z.array(
          z.object({
            id: z.uuid(),
            subject: maybeUntrusted,
            from: maybeUntrusted,
            lastMessageAt: timestamp.nullable(),
          }),
        ),
        hasMore: z.boolean(),
      }),
      z.object({
        channel: z.literal('x_dm'),
        threads: z.array(
          z.object({
            id: z.uuid(),
            peer: maybeUntrusted,
            personId: z.uuid().nullable(),
            optedOut: z.boolean().nullable(),
          }),
        ),
        hasMore: z.boolean(),
      }),
    ]),
    input: z.object({ agentId, channel: z.enum(['email', 'x_dm']), page }),
    async handler({ agentId: id, channel, page: threadPage }) {
      if (channel === 'email') {
        const inbox = await getEmailInbox(id, undefined, threadPage, 1);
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
    http: { method: 'GET', path: '/agents/{agentId}/conversations/{threadId}' },
    output: z.union([
      z.object({
        channel: z.literal('email'),
        threadId: z.uuid(),
        messages: z.array(
          z.object({
            id: z.uuid(),
            receivedAt: timestamp.nullable(),
            from: maybeUntrusted,
            subject: maybeUntrusted,
            body: maybeUntrusted,
            status: z.string().nullable(),
            draft: maybeUntrusted,
            review: z.object({ intentId: z.uuid(), status: z.string().nullable() }).nullable(),
          }),
        ),
        hasOlder: z.boolean(),
      }),
      z.object({
        channel: z.literal('x_dm'),
        threadId: z.uuid(),
        messages: z.array(
          z.object({
            id: z.string(),
            occurredAt: timestamp.nullable(),
            fromAgent: z.boolean(),
            body: maybeUntrusted,
            draft: maybeUntrusted,
            status: z.string().nullable(),
            intentId: z.uuid().nullable(),
          }),
        ),
        hasOlder: z.boolean(),
      }),
    ]),
    input: z.object({
      agentId,
      channel: z.enum(['email', 'x_dm']),
      threadId: z.uuid().describe('Thread ID from list_conversations.'),
      page: page.describe('1-based page; page 1 holds the newest messages.'),
    }),
    async handler({ agentId: id, channel, threadId, page: messagePage }) {
      if (channel === 'email') {
        const inbox = await getEmailInbox(id, threadId, 1, messagePage);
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
    http: { method: 'GET', path: '/approvals' },
    output: z.object({
      globalOutboundPaused: z.boolean(),
      pendingCount: z.number().int(),
      approvals: z.array(
        z.object({
          intentId: z.uuid(),
          agentId: z.uuid(),
          agentName: z.string(),
          agentLifecycle: z.string(),
          actionType: z.string(),
          runId: z.uuid().nullable(),
          createdAt: timestamp,
          expiresAt: timestamp.nullable(),
          recipients: z.array(untrustedText).nullable(),
          subject: maybeUntrusted,
          draft: maybeUntrusted,
          reason: maybeUntrusted,
          followAccount: maybeUntrusted,
          evidence: maybeUntrusted,
          operation: z
            .object({
              operation: z.string(),
              method: z.string(),
              path: maybeUntrusted,
              input: maybeUntrusted,
            })
            .nullable(),
          source: z
            .object({
              channel: z.string(),
              author: maybeUntrusted,
              text: maybeUntrusted,
              url: maybeUntrusted,
            })
            .nullable(),
          blockedReason: z.string().nullable(),
        }),
      ),
    }),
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
    http: { method: 'GET', path: '/agents/{agentId}/memory' },
    output: z.object({
      entries: z.array(
        z.object({
          id: z.uuid(),
          subject: maybeUntrusted,
          topic: maybeUntrusted,
          fact: maybeUntrusted,
          personField: z.string().nullable(),
          personValue: maybeUntrusted,
          noteKind: z.string().nullable(),
          personId: z.uuid().nullable(),
          learnedAt: timestamp,
          expiresOn: z.string().nullable(),
          reviewOn: z.string().nullable(),
          correctedBy: z.string().nullable(),
        }),
      ),
      hasMore: z.boolean(),
    }),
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
    http: { method: 'GET', path: '/agents/{agentId}/knowledge' },
    output: z.object({ documents: z.array(knowledgeDocument) }),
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
    http: { method: 'GET', path: '/outbound-pause' },
    output: z.object({ paused: z.boolean() }),
    input: z.object({}),
    handler: () => getGlobalPause(),
  }),
  defineOperation({
    name: 'list_do_not_contact',
    title: 'List people no agent may contact',
    description:
      'The newest 100 entries on the workspace’s do-not-contact list, with who or what added each one. Use search to find an older entry by email address or handle.',
    scope: 'read',
    annotations: read,
    http: { method: 'GET', path: '/do-not-contact' },
    input: z.object({
      search: z.string().trim().max(200).default('').describe('Part of an address or handle.'),
    }),
    output: z.object({
      total: z.number().int(),
      entries: z.array(
        z.object({
          recipient: z.string(),
          channel: z.string(),
          source: z.enum(['opt-out', 'admin']),
          evidence: untrustedText,
          addedBy: z.string(),
          addedAt: timestamp,
        }),
      ),
    }),
    async handler({ search }) {
      const { entries, total } = await listDoNotContact(search);
      return {
        total,
        entries: entries.map((entry) => ({
          recipient: entry.recipient,
          channel: entry.channel,
          source: entry.source,
          evidence: untrusted(entry.evidence),
          addedBy: entry.agentName ?? entry.actor,
          addedAt: entry.createdAt,
        })),
      };
    },
  }),
];
