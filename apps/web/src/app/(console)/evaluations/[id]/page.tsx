import { notFound } from 'next/navigation';

import { z } from 'zod';

import { EvaluationComparisonView } from '@/app/evaluation-comparison-view';
import { Clock } from '@/app/moment';
import { getEvaluationComparison } from '@/lib/server/evaluation-queries';

export const dynamic = 'force-dynamic';

export default async function EvaluationComparisonPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const detail = await getEvaluationComparison(id);
  if (!detail) notFound();

  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <EvaluationComparisonView detail={detail} />
      </main>
    </Clock>
  );
}
