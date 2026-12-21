'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { redactValue } from '@/lib/observability/redact';
import { hashContract } from '@/lib/runtime/treg/catalog';
import {
  createEvaluationCaseFromSource,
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
      output: redactValue(output, { captureContent: true }),
    }));
  } catch {
    return null;
  }
}
const titleSchema = z.string().trim().min(1).max(200);
export async function saveCaseFromRun(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      runId: z.uuid(),
      title: titleSchema,
    })
    .safeParse({
      agentId: form.get('agentId'),
      runId: form.get('runId'),
      title: form.get('title'),
    });
  if (!parsed.success) return { error: 'Invalid case details.' };

  const fixtures = parseFixtures(form);
  if (!fixtures) return { error: 'Enter a JSON array of up to 20 tool fixtures (64 KB total).' };
  const result = await createEvaluationCaseFromSource(actor, {
    fixtures,
    agentId: parsed.data.agentId,
    title: parsed.data.title,
    sourceKind: 'channel',
    sourceRunId: parsed.data.runId,
    caseInput: '',
  });
  if (!('error' in result)) {
    revalidatePath('/evaluations');
    revalidatePath(`/agents/${parsed.data.agentId}`);
  }
  return result;
}

export async function saveCaseFromEmailMessage(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  // Body is rebuilt server-side from the message; do not apply the playground 16k limit.
  const parsed = z
    .object({
      agentId: z.uuid(),
      messageId: z.uuid(),
      title: titleSchema,
      input: z.string().optional(),
    })
    .safeParse({
      agentId: form.get('agentId'),
      messageId: form.get('messageId'),
      title: form.get('title'),
      input: form.get('input') ?? undefined,
    });
  if (!parsed.success) return { error: 'Invalid case details.' };

  const fixtures = parseFixtures(form);
  if (!fixtures) return { error: 'Enter a JSON array of up to 20 tool fixtures (64 KB total).' };
  const result = await createEvaluationCaseFromSource(actor, {
    fixtures,
    agentId: parsed.data.agentId,
    title: parsed.data.title,
    sourceKind: 'email',
    sourceEmailMessageId: parsed.data.messageId,
    // Replaced server-side by buildEmailDraftInput(); body length is not validated here.
    caseInput: parsed.data.input?.trim() ?? '',
    recipients: [],
  });
  if (!('error' in result)) {
    revalidatePath('/evaluations');
    revalidatePath(`/agents/${parsed.data.agentId}`);
  }
  return result;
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
  if (!parsed.success) return { error: 'Select a case and two configurations.' };

  const result = await enqueueEvaluationComparison(actor, parsed.data);
  if (!('error' in result)) {
    revalidatePath('/evaluations');
    revalidatePath(`/evaluations/${result.comparisonId}`);
    revalidatePath(`/agents/${parsed.data.agentId}`);
  }
  return result;
}
