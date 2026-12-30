import 'server-only';

import { saveEvaluationCase, startEvaluationComparison } from '@/lib/runtime/evaluation';

export async function createEvaluationCase(
  actor: string,
  input: Omit<Parameters<typeof saveEvaluationCase>[0], 'actor'>,
) {
  return saveEvaluationCase({ actor, ...input });
}

export async function enqueueEvaluationComparison(
  actor: string,
  input: Omit<Parameters<typeof startEvaluationComparison>[0], 'actor'>,
) {
  return startEvaluationComparison({ actor, ...input });
}
