'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { redactValue } from '@/lib/observability/redact';
import { hashContract } from '@/lib/runtime/treg/catalog';
import {
  createEvaluationCase,
  enqueueEvaluationComparison,
} from '@/lib/server/evaluation-mutations';

const fixtureSchema = z
  .array(z.object({ tool: z.string().trim().min(1).max(300), input: z.json(), output: z.json() }))
  .max(20);
function parseFixtures(form: FormData) {
  const value = form.get('fixtures');
  if (!value) return [];
  if (typeof value !== 'string' || value.length > 64_000) return null;
  try {
    return fixtureSchema.parse(JSON.parse(value)).map(({ tool, input, output }) => ({
      tool,
      inputHash: hashContract(input),
      input,
      output: redactValue(output, { captureContent: true }),
    }));
  } catch {
    return null;
  }
}
const titleSchema = z.string().trim().min(1).max(200);
const sources = {
  run: (id: string) => ({ runId: id }),
  session: (id: string) => ({ sessionId: id }),
  email: (id: string) => ({ emailMessageId: id }),
};

/** Keeps something an agent received. It is copied from what Orbit stored, not from the form. */
export async function saveCase(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      sourceKind: z.enum(['run', 'session', 'email']),
      sourceId: z.uuid(),
      title: titleSchema,
    })
    .safeParse({
      agentId: form.get('agentId'),
      sourceKind: form.get('sourceKind'),
      sourceId: form.get('sourceId'),
      title: form.get('title'),
    });
  if (!parsed.success) return { error: 'Invalid case details.' };
  const { agentId, sourceKind, sourceId, title } = parsed.data;

  const results = parseFixtures(form);
  if (!results) return { error: 'Enter a JSON array of up to 20 tool fixtures (64 KB total).' };
  const result = await createEvaluationCase(actor, {
    agentId,
    title,
    source: sources[sourceKind](sourceId),
    results,
  });
  if (!('error' in result)) {
    revalidatePath('/evaluations', 'layout');
    revalidatePath(`/agents/${agentId}`);
  }
  return result;
}

/** A case written by hand, which the agent reads as if someone outside had sent it. */
export async function addCase(form: FormData): Promise<{ error?: string; message?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), title: titleSchema, text: z.string().trim().min(1).max(16_000) })
    .safeParse({
      agentId: form.get('agentId'),
      title: form.get('title'),
      text: form.get('text'),
    });
  if (!parsed.success) return { error: 'Choose an agent and write a name and a text.' };
  const { agentId, title, text } = parsed.data;
  const result = await createEvaluationCase(actor, { agentId, title, source: { text } });
  if ('error' in result) return { error: result.error };
  revalidatePath('/evaluations', 'layout');
  return { message: 'Test case added' };
}

export async function startComparison(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      caseId: z.uuid(),
      leftConfigurationId: z.uuid(),
      leftTag: z.string().max(64).optional(),
      rightConfigurationId: z.uuid(),
      rightTag: z.string().max(64).optional(),
    })
    .safeParse({
      agentId: form.get('agentId'),
      caseId: form.get('caseId'),
      leftConfigurationId: form.get('leftConfigurationId'),
      leftTag: form.get('leftTag') || undefined,
      rightConfigurationId: form.get('rightConfigurationId'),
      rightTag: form.get('rightTag') || undefined,
    });
  if (!parsed.success) return { error: 'Choose a test case and two versions.' };

  const result = await enqueueEvaluationComparison(actor, parsed.data);
  if (!('error' in result)) {
    revalidatePath('/evaluations', 'layout');
    revalidatePath(`/evaluations/${result.comparisonId}`);
    revalidatePath(`/agents/${parsed.data.agentId}`);
  }
  return result;
}
