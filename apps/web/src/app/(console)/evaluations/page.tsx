import Link from 'next/link';

import { FlaskConical } from 'lucide-react';
import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { AddTestCase, RunTestCase } from '@/app/test-case-panels';
import { EmptyState } from '@/components/empty-state';
import { ListRow, ListRows } from '@/components/list-row';
import { PageHeading } from '@/components/page-heading';
import { comparisonStatusLabel } from '@/lib/evaluation-status';
import { relevanceSnippet } from '@/lib/people-display';
import { listEvaluationWorkspace } from '@/lib/server/evaluation-queries';

export const dynamic = 'force-dynamic';

export default async function EvaluationsPage({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string; left?: string; right?: string }>;
}) {
  const params = await searchParams;
  const agentId = z.uuid().safeParse(params.agent).data;
  const { agents, cases, comparisons, versions } = await listEvaluationWorkspace(agentId);
  const agent = agents.find(({ id }) => id === agentId);
  // The versions page asks to compare two versions on one of these cases.
  const comparing = agent && params.left && params.right;
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <PageHeading
          title="Test cases"
          description="See how two versions of an agent answer the same thing."
          trail={[{ href: '/settings', label: 'Settings' }]}
          action={agents.length > 0 && <AddTestCase agents={agents} agentId={agentId} />}
        />
        {agent && (
          <p className="list-more test-case-filter">
            Only {agent.name}. <Link href="/evaluations">Show all</Link>
          </p>
        )}
        {cases.length > 0 ? (
          <ListRows label="Test cases">
            {cases.map((row) => {
              const last = comparisons.find(({ caseId }) => caseId === row.id);
              return (
                <li key={row.id}>
                  <ListRow
                    href={`/evaluations/cases/${row.id}`}
                    title={row.title}
                    note={`${row.agentName}: ${relevanceSnippet(row.input) ?? ''}`}
                    state={
                      last ? (
                        <>
                          {comparisonStatusLabel(last.status)},{' '}
                          <Moment at={last.createdAt.toISOString()} as="distance" />
                        </>
                      ) : (
                        'Never run'
                      )
                    }
                  />
                </li>
              );
            })}
          </ListRows>
        ) : (
          <EmptyState icon={<FlaskConical />} title="No test cases yet">
            {agents.length > 0
              ? 'Add one, or save something an agent received from its conversation.'
              : 'Create an agent first.'}
          </EmptyState>
        )}
        {comparing && cases.length > 0 && (
          <RunTestCase
            key={`${params.left}:${params.right}`}
            agentId={agent.id}
            cases={cases.map(({ id, title }) => ({ id, title }))}
            versions={versions}
            left={params.left}
            right={params.right}
            onClosePath={`/evaluations?agent=${agent.id}`}
          />
        )}
      </main>
    </Clock>
  );
}
