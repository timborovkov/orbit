import 'server-only';

import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { configSchema } from '@/lib/runtime/config';
import { repeatedReplyFeedback } from '@/lib/runtime/x/reply-feedback';
import { agents, configurations } from '@/lib/schema';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';

export const replyPreferenceKind = z.enum(['posted', 'edited', 'conversation', 'wording']);
const suggestions = {
  posted:
    'When a conversation warrants a reply, use the agent’s configured voice and answer the specific point that prompted the reply.',
  edited:
    'Lead with the point that prompted the reply. Keep only supporting details that change what the reader needs to know.',
  conversation:
    'Skip threads where a reply would add no substantive point or would merely reward provocation.',
  wording:
    'Answer the author’s specific point in plain language. Remove stock openings and unsupported claims.',
} satisfies Record<z.infer<typeof replyPreferenceKind>, string>;

function preferenceField(kind: z.infer<typeof replyPreferenceKind>) {
  return kind === 'conversation' ? 'engagementCriteria' : 'instructions';
}

export async function getXReplyPreferences(agentId: string) {
  await requireAdmin();
  const repeated = await repeatedReplyFeedback(db(), agentId);
  if (!repeated.length) return null;
  const targets = await db()
    .select({
      id: agents.id,
      name: agents.name,
      version: sql<number>`(
      select max(version) from ${configurations} where agent_id = ${agents.id}
    )`,
    })
    .from(agents)
    .orderBy(agents.name, agents.id);
  return {
    proposals: repeated.map(({ kind, count, shortened }) => ({
      kind,
      count,
      field: preferenceField(kind),
      text:
        kind === 'edited' && shortened < 3
          ? 'Preserve the core of the draft. Keep supporting details that directly answer the post and use the agent’s configured voice.'
          : suggestions[kind],
    })),
    targets: targets.filter(({ version }) => version !== null),
  };
}

export const xReplyPreferenceInput = z.object({
  agentId: z.uuid(),
  kind: replyPreferenceKind,
  text: z.string().trim().min(1).max(1500),
  targets: z
    .array(z.string().regex(/^[\da-f-]{36}:\d+$/i))
    .min(1)
    .max(50),
});

export async function applyXReplyPreference(
  actor: string,
  request: z.infer<typeof xReplyPreferenceInput>,
) {
  return db().transaction(async (tx) => {
    const targets = new Map(
      request.targets.map((target) => {
        const [id, version] = target.split(':');
        return [z.uuid().parse(id), Number(version)] as const;
      }),
    );
    const field = preferenceField(request.kind);
    const updates: {
      current: NonNullable<Awaited<ReturnType<typeof lockConfiguration>>>;
      config: z.infer<typeof configSchema>;
    }[] = [];
    // Always lock in the same order, including the source when sharing with other agents.
    for (const id of [...new Set([request.agentId, ...targets.keys()])].sort()) {
      const current = await lockConfiguration(tx, id);
      if (!current) return { error: 'One of the selected agents has no saved configuration.' };
      if (!targets.has(id)) continue;
      const previous = configSchema.parse(current.config)[field];
      if (previous.split('\n\n').includes(request.text)) continue;
      if (current.version !== targets.get(id))
        return {
          error:
            'A selected configuration changed. Refresh the review and check the selected agents.',
        };
      const config = configSchema.safeParse({
        ...current.config,
        [field]: [previous, request.text].filter(Boolean).join('\n\n'),
      });
      if (!config.success)
        return { error: 'One of the selected configurations has no room for this preference.' };
      updates.push({ current, config: config.data });
    }
    const repeated = await repeatedReplyFeedback(tx, request.agentId);
    if (!repeated.some(({ kind }) => kind === request.kind)) {
      return { error: 'This preference needs feedback from at least three distinct posts.' };
    }
    const saved = await Promise.allSettled(
      updates.map(({ current, config }) =>
        saveNextConfiguration(
          tx,
          actor,
          current,
          { ...current.config, [field]: config[field] },
          { resetDiscovery: false },
        ),
      ),
    );
    const failure = saved.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
    return {
      message: updates.length
        ? 'Preference approved and saved to the selected configurations.'
        : 'The selected configurations already contain this preference.',
    };
  });
}
