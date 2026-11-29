import { EvaluationsWorkbench } from '@/app/evaluations-workbench';
import { listEvaluationWorkspace } from '@/lib/server/evaluation-queries';

export const dynamic = 'force-dynamic';

export default async function EvaluationsPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string }>;
}) {
  const params = await searchParams;
  const agentId = params.agent;
  const workspace = await listEvaluationWorkspace(agentId);

  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <EvaluationsWorkbench
        agentId={agentId}
        agents={workspace.agents}
        cases={workspace.cases.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
        }))}
        comparisons={workspace.comparisons.map((row) => ({
          ...row,
          createdAt: row.createdAt.toISOString(),
        }))}
        versions={workspace.versions}
      />
    </main>
  );
}
