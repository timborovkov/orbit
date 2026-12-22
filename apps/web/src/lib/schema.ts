import type { ModelMessage } from 'ai';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  pgView,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

import type { AgentBudgets } from '@/lib/budgets';
import type { KnowledgeContentKind, KnowledgeDocumentStatus } from '@/lib/knowledge/types';
import type { LifecycleState } from '@/lib/lifecycle';
import type { McpToolAllowlistJson } from '@/lib/mcp-allowlist';
import type { ConsentScope } from '@/lib/policy/scopes';
import type { Scope } from '@/lib/principal';
import type { CrawlStatus, WebTool } from '@/lib/research';
import type { ChatConfigChanges, ChatConfigReview } from '@/lib/runtime/chat-config-proposal';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import type {
  FollowUpOutcomeKind,
  FollowUpSource,
  FollowUpStatus,
} from '@/lib/runtime/follow-ups/types';
import type {
  IntroductionDecision,
  IntroductionDisclosure,
} from '@/lib/runtime/introductions/types';
import type {
  MemoryNote,
  MemorySubject,
  PersonMemoryField,
  RecalledMemory,
} from '@/lib/runtime/memory/types';
import type { Cadence, ScheduleOwner } from '@/lib/runtime/schedules/cadence';
import type { SimulationResult } from '@/lib/runtime/simulation';
import type {
  ReplyRejectionCategory,
  ReplyReviewOutcome,
} from '@/lib/runtime/x/manual-reply-input';
import type { ReplyFeedbackSnapshot } from '@/lib/runtime/x/reply-feedback';
import {
  emptyToolDefaults,
  type ToolDefaults,
  type ToolException,
  type ToolFlow,
  type ToolStage,
} from '@/lib/tool-access';
import type { TregContract } from '@/lib/treg';

const KNOWLEDGE_EMBEDDING_DIMENSIONS = 1536;

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  email: text('email').notNull(),
  credentialHash: text('credential_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export type ApprovalOnReject = 'continue' | 'end';
export interface ApprovalSettings {
  approvalTools: string[];
  approvalExpiresAfterHours: number | null;
  approvalOnReject: ApprovalOnReject;
  approvalSpendCents: number | null;
}

export const agents = pgTable('agents', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  mission: text('mission').notNull(),
  pinnedConfigurationId: uuid('pinned_configuration_id'),
  draftHold: boolean('draft_hold').notNull().default(false),
  pictureKey: text('picture_key'),
  lifecycle: text('lifecycle').$type<LifecycleState>().notNull().default('shadow'),
  discoveryModelRetryAt: timestamp('discovery_model_retry_at', { withTimezone: true }),
  manualXReplyReview: boolean('manual_x_reply_review').notNull().default(false),
  browserOpenWeb: boolean('browser_open_web').notNull().default(false),
  budgets: jsonb('budgets').$type<AgentBudgets>().notNull(),
  approvalTools: jsonb('approval_tools').$type<string[]>().notNull().default([]),
  consentRequiredTools: jsonb('consent_required_tools')
    .$type<ConsentScope[]>()
    .notNull()
    .default(['introduce', 'escalate']),
  /** Optional hours until a pending approval auto-rejects; null disables expiry. */
  approvalExpiresAfterHours: integer('approval_expires_after_hours'),
  approvalOnReject: text('approval_on_reject')
    .$type<ApprovalOnReject>()
    .notNull()
    .default('continue'),
  /** When set, write actions need approval once day spend reaches this many USD cents. */
  approvalSpendCents: integer('approval_spend_cents'),
  memoryFactRetentionDays: integer('memory_fact_retention_days'),
  memoryNoteRetentionDays: integer('memory_note_retention_days'),
  memoryOutcomeRetentionDays: integer('memory_outcome_retention_days'),
  memoryMaintenanceIntervalDays: integer('memory_maintenance_interval_days')
    .$type<1 | 7>()
    .notNull()
    .default(1),
  memoryNextMaintenanceAt: timestamp('memory_next_maintenance_at', { withTimezone: true }),
  webCrawlScopes: jsonb('web_crawl_scopes').$type<string[]>().notNull().default([]),
  /** Admin seed queries and preferred sources for web research guidance. */
  webResearchSeeds: jsonb('web_research_seeds')
    .$type<{ queries: string[]; sources: string[] }>()
    .notNull()
    .default({ queries: [], sources: [] }),
  toolExceptions: jsonb('tool_exceptions').$type<ToolException[]>().notNull().default([]),
  tregDailyCents: integer('treg_daily_cents'),
  tregMonthlyCents: integer('treg_monthly_cents'),
  toolAccessRevision: integer('tool_access_revision').notNull().default(1),
  enabledTools: jsonb('enabled_tools').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const controls = pgTable('controls', {
  toolDefaults: jsonb('tool_defaults').$type<ToolDefaults>().notNull().default(emptyToolDefaults),
  toolDefaultsRevision: integer('tool_defaults_revision').notNull().default(1),
  id: integer('id').primaryKey(),
  paused: boolean('paused').notNull().default(true),
  /** Optional workspace-wide approval tool names; merged with per-agent lists. */
  approvalTools: jsonb('approval_tools').$type<string[]>().notNull().default([]),
});

export const audit = pgTable('audit', {
  id: uuid('id').defaultRandom().primaryKey(),
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const templates = pgTable('templates', {
  toolDefaults: jsonb('tool_defaults').$type<ToolDefaults>().notNull().default(emptyToolDefaults),
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  config: jsonb('config').$type<StoredAgentConfig>().notNull(),
  revision: integer('revision').notNull().default(1),
});

export const configurations = pgTable(
  'agent_configurations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    version: integer('version').notNull(),
    config: jsonb('config').$type<StoredAgentConfig>().notNull(),
    approvalSettings: jsonb('approval_settings').$type<ApprovalSettings>(),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique().on(table.agentId, table.version), unique().on(table.agentId, table.id)],
);

export const configurationTags = pgTable(
  'configuration_tags',
  {
    agentId: uuid('agent_id').notNull(),
    name: text('name').notNull(),
    configurationId: uuid('configuration_id').notNull(),
  },
  (table) => [
    index('configuration_tags_by_version').on(table.configurationId),
    primaryKey({ columns: [table.agentId, table.name] }),
    foreignKey({
      columns: [table.agentId, table.configurationId],
      foreignColumns: [configurations.agentId, configurations.id],
    }).onDelete('cascade'),
  ],
);

export const credentials = pgTable('agent_credentials', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id),
  encryptedKey: text('encrypted_key').notNull(),
});

export const xReplyCredentials = pgTable('x_reply_credentials', {
  routineMinVersion: integer('routine_min_version').notNull().default(1),
  subscriptionType: text('subscription_type'),
  trendSnapshot: jsonb('trend_snapshot').$type<{
    availability?: string;
    signals: {
      topic: string;
      source: string;
      evidence: string;
      observedAt: string;
      expiresAt: string;
    }[];
  }>(),
  engagementAccess: jsonb('engagement_access')
    .$type<Record<string, string>>()
    .notNull()
    .default({}),
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().unique(),
  username: text('username').notNull(),
  encryptedToken: text('encrypted_token').notNull(),
  encryptedRefreshToken: text('encrypted_refresh_token'),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  aiReplyApprovedAt: timestamp('ai_reply_approved_at', { withTimezone: true }),
  aiReplyApprovedBy: text('ai_reply_approved_by'),
  connectionId: uuid('connection_id').defaultRandom().notNull(),
  oauthScopes: text('oauth_scopes').array().notNull().default([]),
  dmEnabledAt: timestamp('dm_enabled_at', { withTimezone: true }),
  dmReplyMode: text('dm_reply_mode')
    .$type<'disabled' | 'approval' | 'automatic'>()
    .default('disabled')
    .notNull(),
  dmRepliesSince: timestamp('dm_replies_since', { withTimezone: true }),
  dmAutomaticSince: timestamp('dm_automatic_since', { withTimezone: true }),
  dmPageToken: text('dm_page_token'),
  dmWatermark: text('dm_watermark'),
  dmHighWater: text('dm_high_water'),
  dmPolledAt: timestamp('dm_polled_at', { withTimezone: true }),
  dmPollResult: text('dm_poll_result'),
  mentionsEnabled: boolean('mentions_enabled').default(false).notNull(),
  mentionsSinceId: text('mentions_since_id'),
  mentionsPageToken: text('mentions_page_token'),
  mentionsHighWaterId: text('mentions_high_water_id'),
  ownRepliesSinceId: text('own_replies_since_id'),
  ownRepliesUntilId: text('own_replies_until_id'),
  ownRepliesHighWaterId: text('own_replies_high_water_id'),
  ownRepliesPollResult: text('own_replies_poll_result'),
  ownRepliesPolledAt: timestamp('own_replies_polled_at', { withTimezone: true }),
  mentionsPolledAt: timestamp('mentions_polled_at', { withTimezone: true }),
  mentionsPollResult: text('mentions_poll_result'),
  postIntervalHours: integer('post_interval_hours'),
  postAutomatic: boolean('post_automatic').default(false).notNull(),
  postPublicMaterial: text('post_public_material').default('').notNull(),
});

export const xOAuthAttempts = pgTable('x_oauth_attempts', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  stateHash: text('state_hash').notNull().unique(),
  encryptedVerifier: text('encrypted_verifier').notNull(),
  adminBinding: text('admin_binding').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const firecrawlCredentials = pgTable('agent_firecrawl_credentials', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  encryptedKey: text('encrypted_key').notNull(),
});

export const tregCredentials = pgTable('agent_treg_credentials', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  encryptedKey: text('encrypted_key').notNull(),
});

export type BrowserAccountStatus = 'unknown' | 'active' | 'needs_login' | 'challenge' | 'failed';
export type BrowserPurpose = 'task' | 'submit' | 'login' | 'takeover';
export type BrowserWriteMode = 'read' | 'ask' | 'full';

export const agentBrowserSites = pgTable(
  'browser_sites',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    homeUrl: text('home_url').notNull(),
    loginUrl: text('login_url'),
    writeMode: text('write_mode').$type<BrowserWriteMode>().notNull().default('read'),
    writesPerHour: integer('writes_per_hour').notNull().default(10),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('browser_sites_agent_id_domain_key').on(table.agentId, table.domain)],
);

export const browserAccounts = pgTable(
  'browser_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    /** 'x', 'reddit' or the domain of one of the agent's added sites. */
    site: text('site').notNull(),
    username: text('username').notNull(),
    handle: text('handle').notNull(),
    encryptedPassword: text('encrypted_password').notNull(),
    encryptedTotpSecret: text('encrypted_totp_secret'),
    automationDisclosed: boolean('automation_disclosed').notNull().default(false),
    status: text('status').$type<BrowserAccountStatus>().notNull().default('unknown'),
    statusDetail: text('status_detail'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('browser_accounts_agent_id_site_key').on(table.agentId, table.site)],
);

export const browserProfiles = pgTable('browser_profiles', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  encryptedState: text('encrypted_state').notNull(),
  generation: integer('generation').default(0).notNull(),
  siteResets: jsonb('site_resets').$type<Partial<Record<string, number>>>().default({}).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const browserLeases = pgTable('browser_leases', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').notNull(),
  purpose: text('purpose').$type<BrowserPurpose>().notNull(),
  holder: text('holder').notNull(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const browserSteps = pgTable(
  'browser_steps',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    /** The browser session. `agentSessionId` is the agent's own session that opened it. */
    sessionId: uuid('session_id').notNull(),
    runId: uuid('run_id'),
    agentSessionId: uuid('agent_session_id').references((): AnyPgColumn => agentSessions.id, {
      onDelete: 'set null',
    }),
    intentId: uuid('intent_id'),
    site: text('site').notNull(),
    purpose: text('purpose').$type<BrowserPurpose>().notNull(),
    step: integer('step').notNull(),
    action: text('action').notNull(),
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    url: text('url'),
    screenshotKey: text('screenshot_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('browser_steps_session_id_step_key').on(table.sessionId, table.step),
    index('browser_steps_agent_created').on(table.agentId, table.createdAt),
  ],
);

export const jobs = pgTable('jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  type: text('type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(5),
  priority: integer('priority').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).defaultNow().notNull(),
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
  claimExpiresAt: timestamp('claim_expires_at', { withTimezone: true }),
  claimedBy: text('claimed_by'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  lastError: text('last_error'),
  idempotencyKey: text('idempotency_key'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export type RunStatus =
  'queued' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'interrupted';

export const runs = pgTable(
  'simulation_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    configurationId: uuid('configuration_id')
      .notNull()
      .references(() => configurations.id),
    introductionWork: boolean('introduction_work').notNull().default(false),
    toolFlow: text('tool_flow').$type<ToolFlow>(),
    origin: text('origin')
      .$type<'playground' | 'email' | 'discovery' | 'replay' | 'channel' | 'admin_chat'>()
      .notNull()
      .default('playground'),
    channel: text('channel'),
    input: text('input').notNull(),
    recipients: jsonb('recipients').$type<string[]>().notNull().default([]),
    status: text('status').$type<RunStatus>().notNull().default('queued'),
    result: jsonb('result').$type<SimulationResult>().notNull(),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    jobId: uuid('job_id').references(() => jobs.id),
    deferReason: text('defer_reason'),
    /** Rotated whenever a worker takes ownership of a running execution; fences stale writers. */
    executionToken: uuid('execution_token'),
  },
  (table) => [unique().on(table.agentId, table.id)],
);

export const people = pgTable('people', {
  id: uuid('id').defaultRandom().primaryKey(),
  internalName: text('internal_name'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export type PersonChannel = string;
export type PersonEvidence = { channel: PersonChannel; sourceId: string };

export const personIdentities = pgTable(
  'person_identities',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    homePersonId: uuid('home_person_id')
      .notNull()
      .unique()
      .references(() => people.id),
    channel: text('channel').$type<PersonChannel>().notNull(),
    identityKey: text('identity_key').notNull(),
    linkState: text('link_state')
      .$type<'standalone' | 'inferred' | 'confirmed'>()
      .notNull()
      .default('standalone'),
    linkedViaId: uuid('linked_via_id'),
    revision: integer('revision').notNull().default(0),
  },
  (table) => [
    unique().on(table.channel, table.identityKey),
    foreignKey({ columns: [table.linkedViaId], foreignColumns: [table.id] }),
    index('person_identities_person').on(table.personId),
  ],
);

export const personEmailConfirmations = pgTable('person_email_confirmations', {
  identityId: uuid('identity_id')
    .primaryKey()
    .references(() => personIdentities.id, { onDelete: 'cascade' }),
  id: uuid('id').defaultRandom().notNull().unique(),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id),
  identityRevision: integer('identity_revision').notNull(),
  address: text('address').notNull(),
  confirmedBy: text('confirmed_by').notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }).defaultNow().notNull(),
});

export const agentIntroductionRecipients = pgTable('agent_introduction_recipients', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  id: uuid('id').defaultRandom().notNull().unique(),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id),
  identityId: uuid('identity_id').references(() => personIdentities.id, { onDelete: 'set null' }),
  confirmationId: uuid('confirmation_id').notNull(),
  address: text('address').notNull(),
});

export const personContacts = pgTable(
  'person_contacts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id),
    kind: text('kind').$type<'phone' | 'instagram'>().notNull(),
    label: text('label').notNull(),
    providerAccountId: text('provider_account_id'),
  },
  (table) => [
    unique().on(table.kind, table.providerAccountId),
    unique().on(table.personId, table.kind, table.label),
  ],
);

export const personIdentityChanges = pgTable('person_identity_changes', {
  id: uuid('id').defaultRandom().primaryKey(),
  identityId: uuid('identity_id')
    .notNull()
    .references(() => personIdentities.id),
  fromPersonId: uuid('from_person_id')
    .notNull()
    .references(() => people.id),
  toPersonId: uuid('to_person_id')
    .notNull()
    .references(() => people.id),
  action: text('action').$type<'infer' | 'confirm' | 'unlink' | 'rollback'>().notNull(),
  actor: text('actor').notNull(),
  reason: text('reason').notNull(),
  evidence: jsonb('evidence').$type<PersonEvidence[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const personLinkRejections = pgTable(
  'person_link_rejections',
  {
    firstIdentityId: uuid('first_identity_id')
      .notNull()
      .references(() => personIdentities.id),
    secondIdentityId: uuid('second_identity_id')
      .notNull()
      .references(() => personIdentities.id),
  },
  (table) => [primaryKey({ columns: [table.firstIdentityId, table.secondIdentityId] })],
);

export const emailMailboxes = pgTable('email_mailboxes', {
  agentId: uuid('agent_id')
    .primaryKey()
    .references(() => agents.id, { onDelete: 'cascade' }),
  address: text('address').notNull().unique(),
  enabled: boolean('enabled').notNull(),
});

export const emailThreads = pgTable(
  'email_threads',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provisional: boolean('provisional').notNull().default(false),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
  },
  (table) => [unique().on(table.agentId, table.id)],
);

export const emailMessages = pgTable(
  'email_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    resendEmailId: text('resend_email_id').notNull(),
    event: jsonb('event').$type<Record<string, unknown>>().notNull(),
    sender: text('sender').notNull(),
    personIdentityId: uuid('person_identity_id').references(() => personIdentities.id),
    personClaim: text('person_claim'),
    subject: text('subject').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    ingestedAt: timestamp('ingested_at', { withTimezone: true }),
    configurationId: uuid('configuration_id').references(() => configurations.id, {
      onDelete: 'set null',
    }),
    receiveJobId: uuid('receive_job_id')
      .unique()
      .references(() => jobs.id, { onDelete: 'set null' }),
    runId: uuid('run_id')
      .unique()
      .references(() => runs.id, { onDelete: 'set null' }),
    /** The mission this message was handed to. */
    sessionId: uuid('session_id').references((): AnyPgColumn => agentSessions.id, {
      onDelete: 'set null',
    }),
    threadId: uuid('thread_id').notNull(),
    messageId: text('message_id'),
    inReplyTo: text('in_reply_to').array().notNull().default([]),
    referenceIds: text('reference_ids').array().notNull().default([]),
    body: text('body'),
    /** What the receiving server found for SPF, DKIM and DMARC; null when it did not say. */
    senderAuthentication: text('sender_authentication').$type<'pass' | 'fail'>(),
    skipReason: text('skip_reason'),
  },
  (table) => [
    unique().on(table.agentId, table.id),
    unique().on(table.agentId, table.resendEmailId),
    unique().on(table.agentId, table.id),
    foreignKey({
      columns: [table.agentId, table.threadId],
      foreignColumns: [emailThreads.agentId, emailThreads.id],
    }).onDelete('cascade'),
  ],
);

export type EvaluationCaseSource = 'playground' | 'email' | 'channel';
export type EvaluationComparisonStatus = 'queued' | 'running' | 'completed' | 'failed';
/** What reaches the agent, as its inbox would show it. */
export interface EvaluationEvent {
  source: Extract<SessionEventSource, 'administrator' | 'external'>;
  type: string;
  body: string;
}
/** A result a tool returned when the case was recorded. */
export interface RecordedResult {
  tool: string;
  inputHash: string;
  /** Older cases kept only the hash. */
  input?: unknown;
  output: unknown;
}

export const evaluationCases = pgTable('evaluation_cases', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  sourceKind: text('source_kind').$type<EvaluationCaseSource>().notNull(),
  sourceChannel: text('source_channel'),
  toolFixtures: jsonb('tool_fixtures').$type<RecordedResult[]>().notNull().default([]),
  sourceRunId: uuid('source_run_id').references(() => runs.id, { onDelete: 'set null' }),
  sourceSessionId: uuid('source_session_id').references((): AnyPgColumn => agentSessions.id, {
    onDelete: 'set null',
  }),
  sourceEmailMessageId: uuid('source_email_message_id').references(() => emailMessages.id, {
    onDelete: 'set null',
  }),
  /** Delivered one after another, each once the agent has finished with the one before. */
  events: jsonb('events').$type<EvaluationEvent[]>().notNull(),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const evaluationComparisons = pgTable('evaluation_comparisons', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  caseId: uuid('case_id')
    .notNull()
    .references(() => evaluationCases.id, { onDelete: 'cascade' }),
  leftTag: text('left_tag'),
  rightTag: text('right_tag'),
  leftConfigurationId: uuid('left_configuration_id')
    .notNull()
    .references(() => configurations.id),
  rightConfigurationId: uuid('right_configuration_id')
    .notNull()
    .references(() => configurations.id),
  leftRunId: uuid('left_run_id').references(() => runs.id, { onDelete: 'set null' }),
  rightRunId: uuid('right_run_id').references(() => runs.id, { onDelete: 'set null' }),
  leftSessionId: uuid('left_session_id').references((): AnyPgColumn => agentSessions.id, {
    onDelete: 'set null',
  }),
  rightSessionId: uuid('right_session_id').references((): AnyPgColumn => agentSessions.id, {
    onDelete: 'set null',
  }),
  status: text('status').$type<EvaluationComparisonStatus>().notNull().default('queued'),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
  error: text('error'),
  memorySnapshot: jsonb('memory_snapshot').$type<RecalledMemory[]>(),
  xReplyFeedbackSnapshot: jsonb('x_reply_feedback_snapshot').$type<ReplyFeedbackSnapshot>(),
});

export type SessionKind = 'mission' | 'admin_chat' | 'playground' | 'evaluation' | 'child';
export type SessionStatus = 'awake' | 'sleeping' | 'ended' | 'failed';
export type SessionEventSource = 'administrator' | 'orbit' | 'external';

export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    configurationId: uuid('configuration_id')
      .notNull()
      .references(() => configurations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<SessionKind>().notNull(),
    /** External writes are recorded and suppressed whatever the agent's lifecycle. */
    simulated: boolean('simulated').notNull(),
    status: text('status').$type<SessionStatus>().notNull().default('awake'),
    parentId: uuid('parent_id').references((): AnyPgColumn => agentSessions.id, {
      onDelete: 'cascade',
    }),
    parentCall: text('parent_call'),
    objective: text('objective').notNull(),
    plan: text('plan').notNull().default(''),
    notes: text('notes').notNull().default(''),
    /** Stands in for log entries before `contextFrom` in the model's context. */
    summary: text('summary').notNull().default(''),
    contextFrom: integer('context_from').notNull().default(1),
    nextSeq: integer('next_seq').notNull().default(1),
    /** The answer the model is writing now. Empty once the step is saved. */
    preview: text('preview').notNull().default(''),
    report: text('report'),
    wakeAt: timestamp('wake_at', { withTimezone: true }),
    wakeReason: text('wake_reason'),
    /** The one queue job that runs this session now or wakes it later. */
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
    /** Rotated whenever a worker takes the session, which fences off the previous one. */
    executionToken: uuid('execution_token'),
    spendMicros: bigint('spend_micros', { mode: 'number' }).notNull().default(0),
    failures: integer('failures').notNull().default(0),
    lastError: text('last_error'),
    actor: text('actor').notNull(),
    /** The memories an evaluation may read, fixed when it starts. Null means live memory. */
    memorySnapshot: jsonb('memory_snapshot').$type<RecalledMemory[]>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (table) => [
    unique('agent_sessions_parent_call').on(table.parentId, table.parentCall),
    uniqueIndex('agent_sessions_mission_idx')
      .on(table.agentId)
      .where(sql`${table.kind} = 'mission'`),
    uniqueIndex('agent_sessions_admin_chat_idx')
      .on(table.agentId, table.actor)
      .where(sql`${table.kind} = 'admin_chat' AND ${table.status} <> 'ended'`),
    index('agent_sessions_agent_idx').on(table.agentId, table.createdAt.desc()),
  ],
);

export const sessionEntries = pgTable(
  'session_entries',
  {
    sessionId: uuid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    kind: text('kind').$type<'events' | 'assistant' | 'tools'>().notNull(),
    message: jsonb('message').$type<ModelMessage>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    /** The version it ran on. A mission and a chat outlive theirs. */
    configurationId: uuid('configuration_id').references(() => configurations.id, {
      onDelete: 'set null',
    }),
  },
  (table) => [primaryKey({ columns: [table.sessionId, table.seq] })],
);

/** Changes an agent suggested in a chat. Only an administrator applies one. */
export const configurationProposals = pgTable(
  'configuration_proposals',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    /** The assistant entry that made the suggestion. */
    seq: integer('seq').notNull(),
    callKey: text('call_key').notNull().unique(),
    baseConfigurationId: uuid('base_configuration_id')
      .notNull()
      .references(() => configurations.id, { onDelete: 'cascade' }),
    changes: jsonb('changes').$type<ChatConfigChanges>().notNull(),
    review: jsonb('review').$type<ChatConfigReview>(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('configuration_proposals_session_idx').on(table.sessionId, table.seq)],
);

export const sessionInbox = pgTable(
  'session_inbox',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    source: text('source').$type<SessionEventSource>().notNull(),
    type: text('type').notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    /** The log entry that showed it to the agent. */
    deliveredSeq: integer('delivered_seq'),
  },
  (table) => [unique('session_inbox_key').on(table.sessionId, table.key)],
);

export const sessionToolCalls = pgTable(
  'session_tool_calls',
  {
    sessionId: uuid('session_id').notNull(),
    seq: integer('seq').notNull(),
    position: integer('position').notNull(),
    callId: text('call_id').notNull(),
    tool: text('tool').notNull(),
    input: jsonb('input').$type<unknown>().notNull(),
    status: text('status').$type<'pending' | 'started' | 'done'>().notNull().default('pending'),
    output: jsonb('output').$type<unknown>(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.seq, table.position] }),
    foreignKey({
      columns: [table.sessionId, table.seq],
      foreignColumns: [sessionEntries.sessionId, sessionEntries.seq],
    }).onDelete('cascade'),
  ],
);

export const actionIntents = pgTable('action_intents', {
  toolTargetRunId: uuid('tool_target_run_id').references(() => runs.id),
  toolStage: text('tool_stage').$type<ToolStage>(),
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id),
  runId: uuid('run_id').references(() => runs.id),
  sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
  /** The session tool call that proposed this, so a retried call is recognised. */
  callKey: text('call_key'),
  /** When a response may be delivered at the earliest. An approval does not move it. */
  notBefore: timestamp('not_before', { withTimezone: true }),
  actionType: text('action_type').notNull(),
  recipients: jsonb('recipients').$type<string[]>().notNull().default([]),
  reviewStatus: text('review_status').$type<'pending' | 'approved' | 'rejected'>(),
  reviewedBy: text('reviewed_by'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewExpiresAt: timestamp('review_expires_at', { withTimezone: true }),
  reviewNote: text('review_note'),
  movedToManualReview: boolean('moved_to_manual_review').notNull().default(false),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  decision: text('decision').notNull(),
  reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const introductionProposals = pgTable(
  'introduction_proposals',
  {
    id: uuid('id')
      .primaryKey()
      .references(() => actionIntents.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id').notNull(),
    runId: uuid('run_id'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'cascade' }),
    firstPersonId: uuid('first_person_id')
      .notNull()
      .references(() => people.id),
    secondPersonId: uuid('second_person_id')
      .notNull()
      .references(() => people.id),
    firstDisclosure: jsonb('first_disclosure').$type<IntroductionDisclosure>().notNull(),
    secondDisclosure: jsonb('second_disclosure').$type<IntroductionDisclosure>().notNull(),
    rationale: text('rationale').notNull(),
    disclosureVersion: integer('disclosure_version').notNull().default(1),
    reviewIntentId: uuid('review_intent_id')
      .unique()
      .references(() => actionIntents.id, { onDelete: 'set null' }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    dismissedBy: text('dismissed_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check(
      'introduction_proposals_owner',
      sql`num_nonnulls(${table.runId}, ${table.sessionId}) = 1`,
    ),
    check(
      'introduction_proposals_dismissal_pair',
      sql`(${table.dismissedAt} IS NULL) = (${table.dismissedBy} IS NULL)`,
    ),
    unique().on(table.id, table.agentId),
    foreignKey({
      columns: [table.agentId, table.runId],
      foreignColumns: [runs.agentId, runs.id],
    }).onDelete('cascade'),
    index('introduction_proposals_created').on(table.createdAt.desc(), table.id.desc()),
  ],
);

export const outboundActions = pgTable('outbound_actions', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  intentId: uuid('intent_id')
    .notNull()
    .unique()
    .references(() => actionIntents.id, { onDelete: 'cascade' }),
  actionType: text('action_type').notNull(),
  status: text('status').$type<'queued' | 'sending' | 'sent' | 'failed' | 'blocked'>().notNull(),
  reason: text('reason'),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  body: text('body').notNull(),
  emailMessageId: uuid('email_message_id').references(() => emailMessages.id, {
    onDelete: 'set null',
  }),
  threadId: uuid('thread_id'),
  provider: text('provider'),
  threadStartedAt: timestamp('thread_started_at', { withTimezone: true }),
  threadPostIds: text('thread_post_ids')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  providerMessageId: text('provider_message_id'),
  providerResult: jsonb('provider_result').$type<Record<string, unknown>>(),
  jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  dispatchAttempt: integer('dispatch_attempt'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});

export const policyDecisions = pgTable('policy_decisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id),
  runId: uuid('run_id'),
  sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
  actionType: text('action_type').notNull(),
  decision: text('decision').notNull(),
  reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
  intentId: uuid('intent_id').references(() => actionIntents.id),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const usageCounters = pgTable(
  'usage_counters',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id),
    period: text('period').notNull(),
    periodStart: date('period_start').notNull(),
    spendMicros: bigint('spend_micros', { mode: 'bigint' }).notNull().default(BigInt(0)),
    requests: integer('requests').notNull().default(0),
    outboundActions: integer('outbound_actions').notNull().default(0),
    /** Posts, authors and media X returned to discovery; X bills each one. */
    xReads: integer('x_reads').notNull().default(0),
  },
  (table) => [unique().on(table.agentId, table.period, table.periodStart)],
);

export const recipientConsents = pgTable(
  'recipient_consents',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    recipient: text('recipient').notNull(),
    scope: text('scope').$type<ConsentScope>().notNull(),
    evidence: text('evidence').notNull(),
    granted: boolean('granted').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    actor: text('actor').notNull(),
    introductionId: uuid('introduction_id'),
    disclosureDigest: text('disclosure_digest'),
    introductionDecision: text('introduction_decision').$type<IntroductionDecision>(),
  },
  (table) => [
    unique('recipient_consents_scope_key')
      .on(table.agentId, table.recipient, table.scope, table.introductionId)
      .nullsNotDistinct(),
    foreignKey({
      columns: [table.introductionId, table.agentId],
      foreignColumns: [introductionProposals.id, introductionProposals.agentId],
    }).onDelete('cascade'),
  ],
);

export type DoNotContactSource = 'opt-out' | 'admin';

/** People no agent may contact. Written through `policy/do-not-contact.ts`, which owns the keys. */
export const doNotContact = pgTable(
  'do_not_contact',
  {
    recipient: text('recipient').primaryKey(),
    source: text('source').$type<DoNotContactSource>().notNull(),
    evidence: text('evidence').notNull(),
    actor: text('actor').notNull(),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [check('do_not_contact_source', sql`${table.source} IN ('opt-out', 'admin')`)],
);

export const knowledgeLibraries = pgTable('knowledge_libraries', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
});

export const knowledgeLibraryGrants = pgTable(
  'knowledge_library_grants',
  {
    libraryId: uuid('library_id')
      .notNull()
      .references(() => knowledgeLibraries.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.libraryId, table.agentId] })],
);

export const webCrawls = pgTable(
  'web_crawls',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id').notNull(),
    runId: uuid('run_id'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'cascade' }),
    intentId: uuid('intent_id')
      .notNull()
      .unique()
      .references(() => actionIntents.id, { onDelete: 'cascade' }),
    jobId: uuid('job_id').references(() => jobs.id),
    seedUrl: text('seed_url').notNull(),
    originHash: text('origin_hash').notNull(),
    providerJobId: text('provider_job_id'),
    pageLimit: integer('page_limit').notNull(),
    depthLimit: integer('depth_limit').notNull(),
    status: text('status').$type<CrawlStatus>().notNull().default('queued'),
    completedPages: integer('completed_pages').notNull().default(0),
    discoveredPages: integer('discovered_pages').notNull().default(0),
    creditsUsed: integer('credits_used'),
    cursor: integer('cursor').notNull().default(0),
    pollRequests: integer('poll_requests').notNull().default(0),
    cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
    cancellationSentAt: timestamp('cancellation_sent_at', { withTimezone: true }),
    reason: text('reason'),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [
    check('web_crawls_owner', sql`num_nonnulls(${table.runId}, ${table.sessionId}) = 1`),
    foreignKey({
      name: 'web_crawls_owned_run_fk',
      columns: [table.agentId, table.runId],
      foreignColumns: [runs.agentId, runs.id],
    }).onDelete('cascade'),
    index('web_crawls_agent_created_idx').on(table.agentId, table.createdAt),
    uniqueIndex('web_crawls_one_active_idx')
      .on(table.agentId)
      .where(sql`status IN ('queued','submitting','running','cancelling')`),
  ],
);

export const webCitations = pgTable(
  'web_citations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id').notNull(),
    runId: uuid('run_id'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'cascade' }),
    intentId: uuid('intent_id')
      .notNull()
      .references(() => actionIntents.id, { onDelete: 'cascade' }),
    crawlId: uuid('crawl_id').references(() => webCrawls.id, { onDelete: 'cascade' }),
    tool: text('tool').$type<WebTool>().notNull(),
    rank: integer('rank').notNull(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    excerpt: text('excerpt').notNull(),
    content: text('content'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check('web_citations_owner', sql`num_nonnulls(${table.runId}, ${table.sessionId}) = 1`),
    foreignKey({
      name: 'web_citations_owned_run_fk',
      columns: [table.agentId, table.runId],
      foreignColumns: [runs.agentId, runs.id],
    }).onDelete('cascade'),
    unique('web_citations_intent_url_unique').on(table.intentId, table.url),
    index('web_citations_run_idx').on(table.agentId, table.runId),
  ],
);

export const knowledgeDocuments = pgTable(
  'knowledge_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    libraryId: uuid('library_id').references(() => knowledgeLibraries.id),
    webCitationId: uuid('web_citation_id').references(() => webCitations.id, {
      onDelete: 'set null',
    }),
    filename: text('filename').notNull(),
    title: text('title').notNull(),
    contentKind: text('content_kind').$type<KnowledgeContentKind>().notNull(),
    mimeType: text('mime_type').notNull(),
    byteSize: integer('byte_size').notNull(),
    objectKey: text('object_key').notNull(),
    revision: uuid('revision').defaultRandom().notNull(),
    processingToken: uuid('processing_token'),
    status: text('status').$type<KnowledgeDocumentStatus>().notNull().default('pending'),
    error: text('error'),
    chunkCount: integer('chunk_count').notNull().default(0),
    embeddedCount: integer('embedded_count').notNull().default(0),
    contentHash: text('content_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    unique('knowledge_documents_web_import_unique').on(table.libraryId, table.webCitationId),
  ],
);

export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'cascade' }),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    contentHash: text('content_hash').notNull(),
    sourceFilename: text('source_filename').notNull(),
    sourceTitle: text('source_title').notNull(),
    page: integer('page'),
    section: text('section'),
    startOffset: integer('start_offset').notNull(),
    endOffset: integer('end_offset').notNull(),
    embedding: vector('embedding', { dimensions: KNOWLEDGE_EMBEDDING_DIMENSIONS }),
    embeddingModel: text('embedding_model'),
    embeddingDimensions: integer('embedding_dimensions'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [unique().on(table.documentId, table.chunkIndex)],
);

export const skills = pgTable('skills', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  body: text('body').notNull(),
  version: integer('version').notNull().default(1),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const agentSkills = pgTable(
  'agent_skills',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => skills.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.skillId] })],
);

export type McpTransport = 'http' | 'sse';

export const mcpConnections = pgTable('mcp_connections', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull().unique(),
  url: text('url').notNull(),
  transport: text('transport').$type<McpTransport>().notNull(),
  encryptedHeaders: text('encrypted_headers'),
  toolAllowlist: jsonb('tool_allowlist').$type<McpToolAllowlistJson>(),
  actor: text('actor').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const agentMcpConnections = pgTable(
  'agent_mcp_connections',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => mcpConnections.id, { onDelete: 'cascade' }),
    toolNames: text('tool_names').array().notNull().default([]),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.connectionId] })],
);

export type SourceEventProvider = string;

export const sourceEvents = pgTable(
  'source_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<SourceEventProvider>().notNull(),
    providerEventId: text('provider_event_id').notNull(),
    accountId: text('account_id'),
    threadId: text('thread_id'),
    admissionStatus: text('admission_status').$type<
      'pending' | 'deferred' | 'admitted' | 'rejected'
    >(),
    admissionReason: text('admission_reason'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    text: text('text').notNull(),
    authorId: text('author_id'),
    authorUsername: text('author_username'),
    authorName: text('author_name'),
    personIdentityId: uuid('person_identity_id').references(() => personIdentities.id),
    personClaim: text('person_claim'),
    providerCreatedAt: timestamp('provider_created_at', { withTimezone: true }),
    ingestedAt: timestamp('ingested_at', { withTimezone: true }).defaultNow().notNull(),
    runId: uuid('run_id')
      .unique()
      .references(() => runs.id, { onDelete: 'set null' }),
  },
  (table) => [
    unique('source_events_delivery_key')
      .on(table.agentId, table.provider, table.accountId, table.providerEventId)
      .nullsNotDistinct(),
    unique().on(table.agentId, table.id),
  ],
);

export const xReplyReviews = pgTable(
  'x_reply_reviews',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id').notNull(),
    runId: uuid('run_id'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    sourceEventId: uuid('source_event_id').notNull(),
    postId: text('post_id').notNull(),
    originKey: text('origin_key').notNull(),
    originalDraft: text('original_draft').notNull(),
    rationale: text('rationale'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    revision: integer('revision').notNull().default(0),
    openedAt: timestamp('opened_at', { withTimezone: true }),
    openedBy: text('opened_by'),
    openedText: text('opened_text'),
  },
  (table) => [
    unique().on(table.agentId, table.originKey),
    unique().on(table.agentId, table.id),
    foreignKey({
      columns: [table.agentId, table.runId],
      foreignColumns: [runs.agentId, runs.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.agentId, table.sourceEventId],
      foreignColumns: [sourceEvents.agentId, sourceEvents.id],
    }).onDelete('cascade'),
    index('x_reply_reviews_post').on(table.agentId, table.postId, table.createdAt.desc()),
  ],
);

export const xReplyReviewEdits = pgTable(
  'x_reply_review_edits',
  {
    reviewId: uuid('review_id')
      .notNull()
      .references(() => xReplyReviews.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    body: text('body').notNull(),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.reviewId, table.revision] })],
);

export const xReplyReviewOutcomes = pgTable(
  'x_reply_review_outcomes',
  {
    reviewId: uuid('review_id').primaryKey(),
    agentId: uuid('agent_id').notNull(),
    status: text('status').$type<ReplyReviewOutcome>().notNull(),
    category: text('category').$type<ReplyRejectionCategory>(),
    note: text('note'),
    finalText: text('final_text'),
    publishedPostId: text('published_post_id'),
    actor: text('actor').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.agentId, table.reviewId],
      foreignColumns: [xReplyReviews.agentId, xReplyReviews.id],
    }).onDelete('cascade'),
    unique().on(table.agentId, table.publishedPostId),
    index('x_reply_review_outcomes_recent').on(table.agentId, table.status, table.createdAt.desc()),
    check(
      'x_reply_review_outcomes_status_check',
      sql`${table.status} in ('posted', 'rejected', 'dismissed')`,
    ),
    check(
      'x_reply_review_outcomes_category_check',
      sql`${table.category} in ('conversation', 'wording')`,
    ),
    check(
      'x_reply_review_outcomes_final_check',
      sql`(${table.status} = 'posted') = (${table.finalText} is not null)`,
    ),
    check(
      'x_reply_review_outcomes_rejection_check',
      sql`${table.status} = 'rejected' or (${table.category} is null and ${table.note} is null)`,
    ),
    check(
      'x_reply_review_outcomes_post_id_check',
      sql`${table.status} = 'posted' or ${table.publishedPostId} is null`,
    ),
  ],
);

export const personRelationshipNotes = pgTable(
  'person_relationship_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id').notNull(),
    emailMessageId: uuid('email_message_id').unique(),
    sourceEventId: uuid('source_event_id').unique(),
    summary: text('summary').notNull(),
    excerpt: text('excerpt').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.agentId, table.emailMessageId],
      foreignColumns: [emailMessages.agentId, emailMessages.id],
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.agentId, table.sourceEventId],
      foreignColumns: [sourceEvents.agentId, sourceEvents.id],
    }).onDelete('cascade'),
  ],
);

export const agentMemories = pgTable(
  'agent_memories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    subjectKind: text('subject_kind').$type<MemorySubject>().notNull(),
    subject: text('subject').notNull(),
    topic: text('topic').notNull(),
    identityKey: text('identity_key').notNull(),
    fact: text('fact').notNull(),
    personField: text('person_field').$type<PersonMemoryField>(),
    personValue: text('person_value'),
    note: jsonb('note').$type<MemoryNote>(),
    quote: text('quote').notNull(),
    runId: uuid('run_id'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'cascade' }),
    sourceKind: text('source_kind').notNull(),
    sourceId: uuid('source_id').notNull(),
    sourceAt: timestamp('source_at', { withTimezone: true }).notNull(),
    learnedAt: timestamp('learned_at', { withTimezone: true }).notNull().defaultNow(),
    expiresOn: date('expires_on'),
    reviewOn: date('review_on'),
    correctedBy: text('corrected_by'),
    correctedAt: timestamp('corrected_at', { withTimezone: true }),
    revision: uuid('revision').notNull().defaultRandom(),
    embedding: vector('embedding', { dimensions: KNOWLEDGE_EMBEDDING_DIMENSIONS }),
    embeddingModel: text('embedding_model'),
  },
  (table) => [
    unique().on(table.agentId, table.subjectKind, table.identityKey),
    unique().on(table.agentId, table.id),
    check('agent_memories_owner', sql`num_nonnulls(${table.runId}, ${table.sessionId}) = 1`),
    foreignKey({
      columns: [table.agentId, table.runId],
      foreignColumns: [runs.agentId, runs.id],
    }).onDelete('cascade'),
  ],
);

export const agentMemoryEvidenceVersions = pgView('agent_memory_evidence_versions', {
  agentId: uuid('agent_id').notNull(),
  id: uuid('id').notNull(),
  revision: uuid('revision').notNull(),
  subject: text('subject').notNull(),
  topic: text('topic').notNull(),
  quote: text('quote').notNull(),
  sourceAt: timestamp('source_at', { withTimezone: true }).notNull(),
  correctedBy: text('corrected_by'),
  runId: uuid('run_id'),
  sessionId: uuid('session_id'),
  sourceKind: text('source_kind').notNull(),
  sourceId: uuid('source_id').notNull(),
}).existing();

const memoryEvidenceColumns = () => ({
  sourceKind: text('source_kind').notNull(),
  sourceId: uuid('source_id').notNull(),
  agentId: uuid('agent_id').notNull(),
  runId: uuid('run_id'),
  sourceAt: timestamp('source_at', { withTimezone: true }).notNull(),
  title: text('title'),
  author: text('author'),
  body: text('body').notNull(),
  label: text('label').notNull(),
  href: text('href').notNull(),
  linkLabel: text('link_label').notNull(),
  channel: text('channel').notNull(),
  personIdentityId: uuid('person_identity_id'),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
});
/** Every message and post the agent received. */
export const messageEvidence = pgView('message_evidence', memoryEvidenceColumns()).existing();
export const runMemoryEvidence = pgView('run_memory_evidence', memoryEvidenceColumns()).existing();
export const memoryEvidence = pgView('memory_evidence', memoryEvidenceColumns()).existing();

export const personMemoryEvidence = pgView('person_memory_evidence', {
  memoryId: uuid('memory_id').notNull(),
  agentId: uuid('agent_id').notNull(),
  personId: uuid('person_id').notNull(),
}).existing();

export const discoveryCursors = pgTable(
  'discovery_cursors',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<SourceEventProvider>().notNull(),
    untilId: text('until_id'),
    highWaterId: text('high_water_id'),
    sinceId: text('since_id'),
    lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
    lastStatus: text('last_status').notNull().default('idle'),
    lastError: text('last_error'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.provider] })],
);

export const followUps = pgTable('follow_ups', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  source: text('source').$type<FollowUpSource>().notNull().default('admin'),
  createdBy: text('created_by').notNull(),
  subject: text('subject').notNull(),
  note: text('note').notNull().default(''),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  status: text('status').$type<FollowUpStatus>().notNull().default('scheduled'),
  attempts: integer('attempts').notNull().default(0),
  jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledBy: text('cancelled_by'),
  cancelReason: text('cancel_reason'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  outcome: text('outcome'),
  outcomeKind: text('outcome_kind').$type<FollowUpOutcomeKind>(),
  waitForEvent: text('wait_for_event'),
  channel: text('channel'),
  accountId: text('account_id'),
  conversationId: text('conversation_id'),
  anchorId: uuid('anchor_id'),
  originatingRunId: uuid('originating_run_id').references(() => runs.id, { onDelete: 'set null' }),
  replyEventId: uuid('reply_event_id').references(() => sourceEvents.id, { onDelete: 'set null' }),
  replyEmailId: uuid('reply_email_id').references(() => emailMessages.id, { onDelete: 'set null' }),
  continuationRunId: uuid('continuation_run_id').references(() => runs.id, {
    onDelete: 'set null',
  }),
  draftRunId: uuid('draft_run_id')
    .unique()
    .references(() => runs.id, { onDelete: 'set null' }),
  approvalIntentId: uuid('approval_intent_id').references(() => actionIntents.id, {
    onDelete: 'set null',
  }),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const agentSchedules = pgTable(
  'agent_schedules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    owner: text('owner').$type<ScheduleOwner>().notNull(),
    text: text('text').notNull(),
    /** The routine this belongs to, such as publishing. */
    routineId: text('routine_id'),
    /** Null for a one-off reminder. */
    cadence: jsonb('cadence').$type<Cadence>(),
    nextAt: timestamp('next_at', { withTimezone: true }).notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('agent_schedules_agent_idx').on(table.agentId, table.nextAt)],
);

export const agentActivityEvents = pgTable('agent_activity_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  summary: text('summary').notNull(),
  detail: text('detail'),
  followUpId: uuid('follow_up_id').references(() => followUps.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const tregCatalog = pgTable('treg_operations', {
  id: text('id').primaryKey(),
  contract: jsonb('contract').$type<TregContract>().notNull(),
});
export const tregUsage = pgTable('treg_usage', {
  status: text('result_status').notNull().default('submitted'),
  excerpt: text('excerpt'),
  mediaKey: text('media_key'),
  pollTask: text('poll_task'),
  credentialBinding: text('credential_binding'),
  pollCount: integer('poll_count').notNull().default(0),
  intentId: uuid('intent_id')
    .primaryKey()
    .references(() => actionIntents.id, { onDelete: 'cascade' }),
  agentId: uuid('agent_id')
    .notNull()
    .references(() => agents.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  reservedMicro: bigint('reserved_micro', { mode: 'number' }).notNull(),
  chargedMicro: bigint('charged_micro', { mode: 'number' }),
  providerCallId: text('provider_call_id'),
});

export const routineResponses = pgTable(
  'routine_responses',
  {
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    routineId: text('routine_id').notNull(),
    sourceId: uuid('source_id').notNull(),
    conversationKey: text('conversation_key').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    eligibleAt: timestamp('eligible_at', { withTimezone: true }).notNull(),
    runId: uuid('run_id').references(() => runs.id, { onDelete: 'set null' }),
    supersededAt: timestamp('superseded_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.agentId, t.routineId, t.sourceId] }),
    index('routine_responses_conversation').on(
      t.agentId,
      t.routineId,
      t.conversationKey,
      t.occurredAt.desc(),
      t.receivedAt.desc(),
    ),
    index('routine_responses_run').on(t.runId),
  ],
);

export const publicationMetrics = pgTable(
  'publication_metrics',
  {
    outboundId: uuid('outbound_id')
      .notNull()
      .references(() => outboundActions.id, { onDelete: 'cascade' }),
    hoursAfterPost: integer('hours_after_post').notNull(),
    observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
    impressions: bigint('impressions', { mode: 'number' }),
    likes: bigint('likes', { mode: 'number' }),
    reposts: bigint('reposts', { mode: 'number' }),
    replies: bigint('replies', { mode: 'number' }),
  },
  (t) => [primaryKey({ columns: [t.outboundId, t.hoursAfterPost] })],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    displayPrefix: text('display_prefix').notNull(),
    scope: text('scope').$type<Scope>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    // Fixed-window request limit, kept on the row so one update authenticates and counts.
    windowStart: timestamp('window_start', { withTimezone: true }).defaultNow().notNull(),
    windowRequests: integer('window_requests').notNull().default(0),
  },
  (table) => [
    check('api_tokens_scope', sql`${table.scope} IN ('read', 'operate', 'admin')`),
    uniqueIndex('api_tokens_active_name_idx')
      .on(table.name)
      .where(sql`revoked_at IS NULL`),
  ],
);

export type OAuthClientKind = 'registered' | 'metadata_document';

/**
 * Public OAuth clients: self-registered (RFC 7591) or identified by the https
 * URL of a Client ID Metadata Document, cached after a validated fetch.
 * `clientId` is not a secret.
 */
export const oauthClients = pgTable(
  'oauth_clients',
  {
    clientId: text('client_id').primaryKey(),
    kind: text('kind').$type<OAuthClientKind>().notNull().default('registered'),
    clientName: text('client_name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // Set at the first consent; unconsented registrations are pruned after a day.
    authorizedAt: timestamp('authorized_at', { withTimezone: true }),
    metadataFetchedAt: timestamp('metadata_fetched_at', { withTimezone: true }),
    metadataExpiresAt: timestamp('metadata_expires_at', { withTimezone: true }),
  },
  (table) => [
    check('oauth_clients_kind', sql`${table.kind} IN ('registered', 'metadata_document')`),
    index('oauth_clients_unauthorized_idx')
      .on(table.createdAt)
      .where(sql`authorized_at IS NULL AND kind = 'registered'`),
  ],
);

/** An administrator's consent for one client. Revoking it ends all of its tokens. */
export const oauthGrants = pgTable(
  'oauth_grants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.clientId, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    scope: text('scope').$type<Scope>().notNull(),
    resource: text('resource').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    windowStart: timestamp('window_start', { withTimezone: true }).defaultNow().notNull(),
    windowRequests: integer('window_requests').notNull().default(0),
    tokenWindowStart: timestamp('token_window_start', { withTimezone: true })
      .defaultNow()
      .notNull(),
    tokenWindowRequests: integer('token_window_requests').notNull().default(0),
  },
  (table) => [
    check('oauth_grants_scope', sql`${table.scope} IN ('read', 'operate', 'admin')`),
    index('oauth_grants_client_idx').on(table.clientId),
    index('oauth_grants_created_idx').on(table.createdAt.desc()),
  ],
);

export const oauthCodes = pgTable(
  'oauth_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    codeHash: text('code_hash').notNull().unique(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
  },
  (table) => [
    index('oauth_codes_grant_idx').on(table.grantId),
    index('oauth_codes_expires_idx').on(table.expiresAt),
  ],
);

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    grantId: uuid('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'access' | 'refresh'>().notNull(),
    /** An access token's scope when it may be narrower than the grant's. */
    scope: text('scope').$type<Scope>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    // A refresh token is single-use: set when it is rotated.
    usedAt: timestamp('used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => [
    check('oauth_tokens_kind', sql`${table.kind} IN ('access', 'refresh')`),
    index('oauth_tokens_grant_idx').on(table.grantId),
    index('oauth_tokens_expires_idx').on(table.expiresAt),
  ],
);
