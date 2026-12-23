import { notFound } from 'next/navigation';

import { z } from 'zod';

import { Clock, Moment } from '@/app/moment';
import { RunTestCase } from '@/app/test-case-panels';
import { ExternalLink } from '@/components/external-link';
import { Group } from '@/components/group';
import { ListRow } from '@/components/list-row';
import { PageHeading } from '@/components/page-heading';
import { Button } from '@/components/ui/button';
import { comparisonStatusLabel, versionName } from '@/lib/evaluation-status';
import { listEvaluationWorkspace } from '@/lib/server/evaluation-queries';

export const dynamic = 'force-dynamic';

/** One test case: what the agent is given, and how its versions answered so far. */
export default async function TestCasePage({ params }: { params: Promise<{ id: string }> }) {
  const id = z.uuid().safeParse((await params).id).data;
  if (!id) notFound();
  const { cases, comparisons, versions } = await listEvaluationWorkspace(undefined, id);
  const testCase = cases[0];
  if (!testCase) notFound();
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <main className="workspace-main person-record" id="main" tabIndex={-1}>
        <PageHeading
          title={testCase.title}
          description={
            <>
              For {testCase.agentName}, saved{' '}
              <Moment at={testCase.createdAt.toISOString()} as="sentence" />
            </>
          }
          trail={[{ href: '/evaluations', label: 'Test cases' }]}
          action={
            <RunTestCase
              agentId={testCase.agentId}
              cases={[{ id, title: testCase.title }]}
              versions={versions.filter(({ agentId }) => agentId === testCase.agentId)}
              trigger={<Button type="button">Run</Button>}
            />
          }
        />
        <Group title="What the agent is given">
          <div className="introduction-text">
            <p className="preserve-text">{testCase.input}</p>
            {testCase.externalSourceHref && (
              <ExternalLink className="person-source-link" href={testCase.externalSourceHref}>
                View original on {testCase.sourceLabel}
              </ExternalLink>
            )}
          </div>
        </Group>
        <Group title="Results">
          {comparisons.map((row) => (
            <ListRow
              key={row.id}
              href={`/evaluations/${row.id}`}
              title={`${versionName(row.leftVersion, row.leftTag)} and ${versionName(row.rightVersion, row.rightTag)}`}
              note={row.error}
              state={
                <>
                  {comparisonStatusLabel(row.status)},{' '}
                  <Moment at={row.createdAt.toISOString()} as="distance" />
                </>
              }
            />
          ))}
          {!comparisons.length && <p className="group-empty">Never run.</p>}
        </Group>
      </main>
    </Clock>
  );
}
