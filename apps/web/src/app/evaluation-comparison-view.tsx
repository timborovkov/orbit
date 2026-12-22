import { Moment } from '@/app/moment';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { RunContent } from '@/app/run-content';
import { SessionLog, SessionWork } from '@/app/session-log';
import { ExternalLink } from '@/components/external-link';
import { PageHeading } from '@/components/page-heading';
import { comparisonStatusLabel, comparisonTone, versionName } from '@/lib/evaluation-status';
import type { getEvaluationComparison } from '@/lib/server/evaluation-queries';
import { sessionCost, sessionStatusLabel } from '@/lib/session-display';

type Detail = NonNullable<Awaited<ReturnType<typeof getEvaluationComparison>>>;

function sideStatus({ run, session }: Detail['left']) {
  if (session) return sessionStatusLabel(session.status);
  return run ? comparisonStatusLabel(run.status) : 'Waiting to start';
}

function SideColumn({
  side,
  agentName,
  preferDraftAnswer,
  sourceLabel,
}: {
  side: Detail['left'];
  agentName: string;
  preferDraftAnswer: boolean;
  sourceLabel: string;
}) {
  const { run, session } = side;
  const name = versionName(side.version, side.tag);
  return (
    <section className="evaluation-side" aria-label={name}>
      <header className="evaluation-side-heading">
        <h2>{name}</h2>
        <span className="state-label" role="status">
          {sideStatus(side)}
        </span>
      </header>
      {session && (
        <div className="grid min-w-0 gap-4">
          {session.lastError && <p className="form-error">{session.lastError}</p>}
          <div className="grid min-w-0 gap-5">
            <SessionLog session={session} agentName={agentName} />
          </div>
          <details className="evaluation-input">
            <summary>Details</summary>
            <p className="muted">Cost {sessionCost(session.spendMicros)}</p>
            <SessionWork session={session} />
          </details>
        </div>
      )}
      {run && (
        <RunContent
          run={run}
          interrupted={run.status === 'interrupted'}
          preferDraftAnswer={preferDraftAnswer}
          sourceLabel={sourceLabel}
        />
      )}
      {!run && !session && <p className="muted">This version has not produced anything.</p>}
    </section>
  );
}

export function EvaluationComparisonView({ detail }: { detail: Detail }) {
  const pending = detail.comparison.status === 'queued' || detail.comparison.status === 'running';
  const { preferDraftAnswer, sourceLabel } = detail;
  return (
    <div className="evaluation-comparison">
      <PendingRunRefresh active={pending} />
      <PageHeading
        title={detail.comparison.caseTitle}
        description={
          <>
            How two versions of {detail.comparison.agentName} answered,{' '}
            <Moment at={detail.comparison.createdAt.toISOString()} as="sentence" />
          </>
        }
        trail={[
          { href: '/evaluations', label: 'Test cases' },
          { href: `/evaluations/cases/${detail.comparison.caseId}`, label: 'This case' },
        ]}
        action={
          <span
            className="state-label"
            role="status"
            data-tone={comparisonTone(detail.comparison.status)}
          >
            {comparisonStatusLabel(detail.comparison.status)}
          </span>
        }
      />
      <section className="evaluation-shared-input" aria-label="What they were given">
        <h2>What they were given</h2>
        <p className="preserve-text">
          {detail.comparison.caseEvents.map(({ body }) => body).join('\n\n')}
        </p>
        {detail.externalSourceHref && (
          <ExternalLink className="person-source-link" href={detail.externalSourceHref}>
            View original on {sourceLabel}
          </ExternalLink>
        )}
      </section>
      {detail.comparison.error && (
        <p role="alert" className="form-error">
          {detail.comparison.error}
        </p>
      )}
      <div className="evaluation-side-by-side">
        <SideColumn
          side={detail.left}
          agentName={detail.comparison.agentName}
          preferDraftAnswer={preferDraftAnswer}
          sourceLabel={sourceLabel}
        />
        <SideColumn
          side={detail.right}
          agentName={detail.comparison.agentName}
          preferDraftAnswer={preferDraftAnswer}
          sourceLabel={sourceLabel}
        />
      </div>
    </div>
  );
}
