import { eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { weeklyText } from '@/lib/routine-plan';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { type AgentConfig, defaultLimits } from '@/lib/runtime/config';
import {
  configuredRoutine,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine, followingSettings } from '@/lib/runtime/x/following/settings';
import { publicationFormatInstructions, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_ENGAGE_GRANT, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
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
  const weekly = policy && weeklyText(policy, ' posts');
  return lines(
    publishingInstructions,
    weekly && `Aim for ${weekly}.`,
    policy?.preferred &&
      `Best time to post: ${policy.preferred.start} to ${policy.preferred.end}, in your time zone.`,
    labelled('Topics', policy?.topics),
    labelled('Mix of formats', policy?.formatMix),
    policy?.providerTrends && 'You may look at what is trending when it fits the mission.',
    publicationFormatInstructions(policy?.formats ?? []),
    labelled('Facts your administrator approved for public posts', publicFacts),
  );
}

function following(config: AgentConfig) {
  const rules =
    configuredRoutine(config, followingRoutine).following ?? followingSettings.parse({});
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
  const replies = agent.manualXReplyReview || may(X_REPLY_ACTION) || may(X_ENGAGE_GRANT);
  return Object.entries({
    'Replies on X':
      replies &&
      configuredRoutine(config, X_REPLY_ROUTINE).inspectPublicMedia &&
      'Before you answer a post that has images or links, look at its images with x_look_at_images and open its links with your web tools, if you have any.',
    'Your own posts on X': may(X_POST_ACTION) && posting(config, connection?.publicFacts),
    'Accounts to follow on X': (may('x.follow') || may('x.unfollow')) && following(config),
    Limits: limits(config),
  }).flatMap(([label, value]) => (value ? [`## ${label}\n${value}`] : []));
}
