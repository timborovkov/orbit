import Link from 'next/link';

import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { RunContent } from '@/app/run-content';
import { SessionLog, SessionWork } from '@/app/session-log';
import { ExternalLink } from '@/components/external-link';
import { comparisonStatusLabel } from '@/lib/evaluation-status';
import { formatUtcTimestamp } from '@/lib/format';
import type { getEvaluationComparison } from '@/lib/server/evaluation-queries';
import { sessionCost, sessionStatusLabel } from '@/lib/session-display';

type Detail = NonNullable<Awaited<ReturnType<typeof getEvaluationComparison>>>;

function sideStatus({ run, session }: Detail['left']) {
  if (session) return sessionStatusLabel(session.status);
  return run ? comparisonStatusLabel(run.status) : 'Waiting to start';
}

function SideColumn({
  label,
  side,
  agentName,
  preferDraftAnswer,
  sourceLabel,
}: {
  label: string;
  side: Detail['left'];
  agentName: string;
  preferDraftAnswer: boolean;
  sourceLabel: string;
}) {
  const { run, session } = side;
  return (
    <section className="evaluation-side" aria-label={label}>
      <header className="evaluation-side-heading">
        <h2>
          {label}
          {side.version !== null ? ` · v${side.version}` : ''}
        </h2>
        <p className="muted">{side.configName || 'Configuration snapshot'}</p>
        <span className="state-label" role="status">
          {sideStatus(side)}
        </span>
      </header>
      {session && (
        <div className="grid min-w-0 gap-4">
          <p className="muted text-sm">AI spend {sessionCost(session.spendMicros)}</p>
          {session.lastError && <p className="form-error">{session.lastError}</p>}
          <div className="grid min-w-0 gap-5">
            <SessionLog session={session} agentName={agentName} />
          </div>
          <details className="evaluation-input">
            <summary>Plan and notes</summary>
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
      <nav className="agent-breadcrumb" aria-label="Breadcrumb">
        <Link href="/evaluations">Evaluations</Link>
      </nav>
      <div className="library-page-heading">
        <div>
          <h1>{detail.comparison.caseTitle}</h1>
          <p className="muted">
            {detail.comparison.agentName} · {sourceLabel} case ·{' '}
            <time dateTime={detail.comparison.createdAt.toISOString()}>
              {formatUtcTimestamp(detail.comparison.createdAt)}
            </time>
          </p>
        </div>
        <span className="state-label" role="status">
          {comparisonStatusLabel(detail.comparison.status)}
        </span>
      </div>
      <section className="evaluation-shared-input" aria-label="Shared case input">
        <h2>Shared input</h2>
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
          label="Configuration A"
          side={detail.left}
          agentName={detail.comparison.agentName}
          preferDraftAnswer={preferDraftAnswer}
          sourceLabel={sourceLabel}
        />
        <SideColumn
          label="Configuration B"
          side={detail.right}
          agentName={detail.comparison.agentName}
          preferDraftAnswer={preferDraftAnswer}
          sourceLabel={sourceLabel}
        />
      </div>
    </div>
  );
}
