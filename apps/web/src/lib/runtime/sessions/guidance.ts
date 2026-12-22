import { eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { type AgentConfig, defaultLimits, discoverySettings } from '@/lib/runtime/config';
import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import { FIELD_LABELS, OP_LABELS } from '@/lib/runtime/x/discovery-filters/types';
import { followingRoutine, followingSettings } from '@/lib/runtime/x/following/settings';
import { publicationFormatInstructions, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_ENGAGE_GRANT } from '@/lib/runtime/x/reply-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { type agents, xReplyCredentials } from '@/lib/schema';

const lines = (...rows: (string | number | false | undefined)[]) => rows.filter(Boolean).join('\n');
const labelled = (label: string, value?: string) => {
  const text = value?.trim();
  return text ? `${label}: ${text}` : undefined;
};

function posting(config: AgentConfig, publicFacts?: string) {
  const { publishingInstructions, editorialPolicy: policy } = configuredRoutine(
    config,
    X_PUBLISH_ROUTINE,
  );
  return lines(
    publishingInstructions,
    policy && `Aim for ${policy.weeklyMinimum} to ${policy.weeklyMaximum} posts a week.`,
    policy?.preferred &&
      `Best time to post: ${policy.preferred.start} to ${policy.preferred.end}, in your time zone.`,
    labelled('Topics', policy?.topics),
    labelled('Mix of formats', policy?.formatMix),
    policy?.providerTrends && 'You may look at what is trending when it fits the mission.',
    publicationFormatInstructions(policy?.formats ?? []),
    labelled('Facts your administrator approved for public posts', publicFacts),
  );
}

function searches(config: AgentConfig) {
  const queries = config.xDiscoveryPaused ? [] : configuredXQueries(config);
  const { filters } = discoverySettings(config);
  return lines(
    queries.length > 0 &&
      'Your administrator suggests these X searches. Use them, vary them or write your own.',
    ...queries.map(({ query }) => `- ${query}`),
    `Leave posts alone that are older than ${filters.maxPostAgeHours} hours.`,
    filters.skipRecentlyEngagedAuthors &&
      `Leave people alone you talked to in the last ${filters.recentlyEngagedWithinHours} hours, unless they answer you.`,
    filters.rules.length > 0 && 'Only join in where all of this holds:',
    ...filters.rules.map(
      ({ field, op, value }) =>
        `- ${FIELD_LABELS[field]} ${OP_LABELS[op]} ${Array.isArray(value) ? value.join(', ') : (value ?? '')}`,
    ),
  );
}

function following(config: AgentConfig) {
  const rules = configuredRoutine(config, followingRoutine).following ?? followingSettings.parse({});
  const accounts = (names: string[]) => names.map((name) => `@${name}`).join(', ');
  return lines(
    rules.strategy,
    labelled('When to unfollow', rules.cleanup),
    `Aim to follow about ${rules.target} accounts, and never more than ${rules.cap}.`,
    labelled('Consider', accounts(rules.consider)),
    labelled('Never unfollow', accounts(rules.pins)),
  );
}

function limits(config: AgentConfig) {
  const { quietHours, maxPostsPerDay, postSpacingHours, responseDelaySeconds } =
    config.limits ?? defaultLimits;
  return lines(
    'Orbit holds back what you send until these allow it. Plan with them.',
    responseDelaySeconds > 0 &&
      `An answer leaves ${responseDelaySeconds} seconds after the message it answers, at the earliest.`,
    quietHours &&
      `Nothing leaves between ${quietHours.start} and ${quietHours.end} (${agentTimeZone(config)}).`,
    maxPostsPerDay && `At most ${maxPostsPerDay} posts of your own a day.`,
    postSpacingHours && `At least ${postSpacingHours} hours between two posts.`,
  );
}

/** What the administrator wrote for each routine the agent may use, as sections of its prompt. */
export async function routineGuidance(agent: typeof agents.$inferSelect, config: AgentConfig) {
  const may = (type: string) => agent.enabledTools.includes(type);
  const [connection] = may(X_POST_ACTION)
    ? await db()
        .select({ publicFacts: xReplyCredentials.postPublicMaterial })
        .from(xReplyCredentials)
        .where(eq(xReplyCredentials.agentId, agent.id))
    : [];
  return Object.entries({
    'Your own posts on X': may(X_POST_ACTION) && posting(config, connection?.publicFacts),
    'Conversations to find on X': may(X_ENGAGE_GRANT) && searches(config),
    'Accounts to follow on X': (may('x.follow') || may('x.unfollow')) && following(config),
    Limits: limits(config),
  }).flatMap(([label, value]) => (value ? [`## ${label}\n${value}`] : []));
}
