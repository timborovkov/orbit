import Link from 'next/link';

import { FlaskConical, GitCompareArrows } from 'lucide-react';

import { ExternalLink } from '@/components/external-link';
import { LibraryEmpty } from '@/components/library-table';
import { formatUtcTimestamp } from '@/lib/format';

export interface EvaluationCaseRow {
  id: string;
  agentId: string;
  title: string;
  sourceLabel: string;
  externalSourceHref: string | null;
  input: string;
  createdAt: string;
  agentName: string;
}

export interface EvaluationComparisonRow {
  id: string;
  agentId: string;
  caseId: string;
  status: string;
  createdAt: string;
  caseTitle: string;
  agentName: string;
  error: string | null;
}

const statusLabels: Record<string, string> = {
  queued: 'Waiting to start',
  running: 'Working on it',
  completed: 'Done',
  failed: 'Failed',
};
export const comparisonStatusLabel = (status: string) => statusLabels[status] ?? 'Stopped early';

function CaseSource({ sourceLabel, externalSourceHref }: EvaluationCaseRow) {
  return externalSourceHref ? (
    <ExternalLink className="person-source-link" href={externalSourceHref}>
      View original on {sourceLabel}
    </ExternalLink>
  ) : (
    sourceLabel
  );
}

export function EvaluationLists({
  cases,
  comparisons,
}: {
  cases: EvaluationCaseRow[];
  comparisons: EvaluationComparisonRow[];
}) {
  return (
    <div className="evaluation-lists">
      <section aria-labelledby="cases-heading">
        <div className="editor-section-heading">
          <h2 id="cases-heading">Saved cases</h2>
          <p className="muted">Things the agent received, saved to compare versions on.</p>
        </div>
        {cases.length === 0 && (
          <LibraryEmpty
            icon={<FlaskConical />}
            title="No cases yet"
            description="Save a try or an inbound message from the agent’s pages."
          />
        )}
        {cases.length > 0 && (
          <>
            <div className="library-table-wrap">
              <table className="library-table">
                <thead>
                  <tr>
                    <th scope="col">Title</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Source</th>
                    <th scope="col">Saved</th>
                  </tr>
                </thead>
                <tbody>
                  {cases.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <Link
                          className="library-primary person-source-link"
                          href={`/evaluations?agent=${row.agentId}&case=${row.id}#start-comparison-heading`}
                        >
                          {row.title}
                        </Link>
                        <details className="evaluation-input">
                          <summary>View input</summary>
                          <p className="preserve-text">{row.input}</p>
                        </details>
                      </td>
                      <td>{row.agentName}</td>
                      <td>
                        <CaseSource {...row} />
                      </td>
                      <td>
                        <time dateTime={row.createdAt}>
                          {formatUtcTimestamp(new Date(row.createdAt))}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="library-card-list">
              {cases.map((row) => (
                <li key={row.id} className="library-card">
                  <div className="library-card-copy">
                    <Link
                      className="library-primary person-source-link"
                      href={`/evaluations?agent=${row.agentId}&case=${row.id}#start-comparison-heading`}
                    >
                      {row.title}
                    </Link>
                    <details className="evaluation-input">
                      <summary>View input</summary>
                      <p className="preserve-text">{row.input}</p>
                    </details>
                    <div className="library-meta">
                      {row.agentName} · <CaseSource {...row} /> ·{' '}
                      <time dateTime={row.createdAt}>
                        {formatUtcTimestamp(new Date(row.createdAt))}
                      </time>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section aria-labelledby="comparisons-heading">
        <div className="editor-section-heading">
          <h2 id="comparisons-heading">Comparisons</h2>
          <p className="muted">Open a past side-by-side replay to inspect drafts and policy.</p>
        </div>
        {comparisons.length === 0 && (
          <LibraryEmpty
            icon={<GitCompareArrows />}
            title="No comparisons yet"
            description="Start a comparison once you have a case and at least two configuration versions."
          />
        )}
        {comparisons.length > 0 && (
          <>
            <div className="library-table-wrap">
              <table className="library-table">
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Status</th>
                    <th scope="col">Started</th>
                  </tr>
                </thead>
                <tbody>
                  {comparisons.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <div className="library-primary">
                          <Link href={`/evaluations/${row.id}`}>{row.caseTitle}</Link>
                        </div>
                        {row.error && <div className="library-secondary">{row.error}</div>}
                      </td>
                      <td>{row.agentName}</td>
                      <td>
                        <span className="state-label">{comparisonStatusLabel(row.status)}</span>
                      </td>
                      <td>
                        <time dateTime={row.createdAt}>
                          {formatUtcTimestamp(new Date(row.createdAt))}
                        </time>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="library-card-list">
              {comparisons.map((row) => (
                <li key={row.id} className="library-card">
                  <div className="library-card-copy">
                    <div className="library-primary">
                      <Link href={`/evaluations/${row.id}`}>{row.caseTitle}</Link>
                    </div>
                    {row.error && <div className="library-secondary">{row.error}</div>}
                    <div className="library-meta">
                      {row.agentName} ·{' '}
                      <span className="state-label">{comparisonStatusLabel(row.status)}</span> ·{' '}
                      <time dateTime={row.createdAt}>
                        {formatUtcTimestamp(new Date(row.createdAt))}
                      </time>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}
