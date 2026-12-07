import {
  Ban,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  MessageSquareText,
  ShieldOff,
} from 'lucide-react';

import { KnowledgeCitations } from '@/app/knowledge-citations';
import { MemoryCitations } from '@/app/memory-citations';
import { ModelCallDetails } from '@/app/model-call-details';
import { TregCitations } from '@/app/treg-citations';
import { WebCitations } from '@/app/web-citations';
import { formatUtcTimestamp } from '@/lib/format';
import { emailMessageText } from '@/lib/runtime/email/input';
import { draftAnswerFromResult, groundedAnswerFromResult } from '@/lib/runtime/simulation';
import { xReplyReviewUrl } from '@/lib/runtime/x/manual-reply-input';
import type { runs } from '@/lib/schema';

function PolicyLabel({ policy }: { policy: string | undefined }) {
  if (policy === 'allow') {
    return (
      <span className="suppressed-label">
        <Check size={13} aria-hidden="true" /> Allowed
      </span>
    );
  }
  if (policy === 'needs-approval') {
    return (
      <span className="suppressed-label">
        <Clock3 size={13} aria-hidden="true" /> Needs approval
      </span>
    );
  }
  if (policy === 'deny' || policy === 'denied') {
    return (
      <span className="suppressed-label denied">
        <Ban size={13} aria-hidden="true" /> Denied
      </span>
    );
  }
  return (
    <span className="suppressed-label">
      <ShieldOff size={13} aria-hidden="true" /> Not sent
    </span>
  );
}

function RunInput({ run }: { run: typeof runs.$inferSelect }) {
  const email = run.channel === 'email' || run.origin === 'email';
  const message = email ? emailMessageText(run.input) : run.input;
  return (
    <section className="run-input">
      <h3>{email ? 'Incoming email' : 'Input'}</h3>
      <p className="preserve-text">{message || run.input}</p>
      {message && message !== run.input && (
        <details className="run-metadata">
          <summary>Full email input</summary>
          <p className="preserve-text">{run.input}</p>
        </details>
      )}
    </section>
  );
}

function ModelCallHistory({
  run,
  sourceLabel,
}: {
  run: typeof runs.$inferSelect;
  sourceLabel?: string;
}) {
  const { modelCalls, steps } = run.result;
  if (!modelCalls?.length && !steps.length) return null;
  const fallbackSource = run.origin === 'replay' ? 'Evaluation replay' : 'Playground';
  return (
    <section>
      <h3>Model calls</h3>
      {modelCalls?.length ? (
        modelCalls.map((call) => (
          <ModelCallDetails
            key={`${call.stage}-${call.generation}`}
            call={call}
            source={call.channel ? (sourceLabel ?? call.channel) : fallbackSource}
          />
        ))
      ) : (
        <p className="muted">Model settings unavailable for this run.</p>
      )}
    </section>
  );
}

export function RunContent({
  run,
  interrupted = false,
  sourceLabel,
  /** Email drafting (and email evaluation replay) show uncited drafts, matching the inbox. */
  preferDraftAnswer = false,
}: {
  run: typeof runs.$inferSelect;
  interrupted?: boolean;
  sourceLabel?: string;
  preferDraftAnswer?: boolean;
}) {
  const pending =
    !interrupted &&
    (run.status === 'queued' || run.status === 'running' || run.status === 'awaiting_approval');
  const grounded = groundedAnswerFromResult(run.result);
  const draft = preferDraftAnswer && !grounded ? draftAnswerFromResult(run.result) : null;
  return (
    <div className="run-content">
      <RunInput run={run} />
      {interrupted && (
        <div className="run-notice">
          <CircleAlert size={18} aria-hidden="true" />
          <p>{run.deferReason ?? 'This run was interrupted.'} Any partial results are saved.</p>
        </div>
      )}
      {run.result.error && (
        <div className="run-notice error">
          <CircleAlert size={18} aria-hidden="true" />
          <p>{run.result.error}</p>
        </div>
      )}
      {grounded && (
        <section>
          <h3>
            {grounded.memories.length || grounded.webSources.length || grounded.tregSources.length
              ? 'Answer'
              : 'Answer from knowledge'}
          </h3>
          <p className="preserve-text">{grounded.answer}</p>
          <KnowledgeCitations agentId={run.agentId} sources={grounded.sources} />
          <MemoryCitations agentId={run.agentId} references={grounded.memories} />
          <WebCitations sources={grounded.webSources} />
          <TregCitations output={grounded.tregSources} />
        </section>
      )}
      {draft && (
        <section>
          <h3>Draft reply</h3>
          <p className="preserve-text">{draft.answer}</p>
        </section>
      )}
      {run.result.steps.map((step) => (
        <details key={step.stage} className="evaluation-detail">
          <summary>
            <span>{step.stage === 'evaluator' ? 'Evaluation' : 'Response planning'}</span>
            <span className="muted">
              {step.decision.relevant ? 'Relevant' : 'Not relevant'} ·{' '}
              {Math.round(step.decision.priority * 100)}% priority
            </span>
            <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
          </summary>
          <p>{step.decision.reason}</p>
          <ul>
            {step.decision.actions.map((action) => (
              <li key={action.type}>
                {action.type}: {action.reason}
              </li>
            ))}
          </ul>
          {!!step.replyFeedback?.length && (
            <div className="space-y-1">
              <h4>Reviewed X examples</h4>
              <ul>
                {step.replyFeedback.map(({ id, kind, cited }) => (
                  <li key={id}>
                    <a
                      href={
                        xReplyReviewUrl(run.agentId) +
                        '&replyHistory=1&replyExample=' +
                        id +
                        '#x-reply-' +
                        id
                      }
                    >
                      {
                        {
                          posted: 'Posted as drafted',
                          edited: 'Edited and posted',
                          conversation: 'Wrong conversation',
                          wording: 'Poor wording',
                        }[kind]
                      }
                    </a>
                    {' · ' + (cited ? 'Cited by agent' : 'Supplied to agent')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="run-usage">
            {step.model} · {step.inputTokens} input / {step.outputTokens} output tokens ·{' '}
            {step.costMicros === undefined
              ? 'Cost not reported'
              : `$${(step.costMicros / 1_000_000).toFixed(6)} USD`}
          </p>
        </details>
      ))}
      <ModelCallHistory run={run} sourceLabel={sourceLabel} />
      <ProposedActions run={run} pending={pending} />
      <RunResources result={run.result} />
      <details className="run-metadata">
        <summary>Run metadata</summary>
        <p>Run {run.id}</p>
        <p>{run.actor}</p>
        <p>{formatUtcTimestamp(run.createdAt)}</p>
      </details>
    </div>
  );
}

function ProposedActions({ run, pending }: { run: typeof runs.$inferSelect; pending: boolean }) {
  return (
    <section className="proposals">
      <div className="result-section-heading">
        <h3>Proposed actions</h3>
        <span className="muted">
          {run.result.actions.length}
          {(run.origin === 'playground' || run.origin === 'replay') && ' · Simulation only'}
        </span>
      </div>
      {!run.result.actions.length && (
        <p className="muted">
          {pending ? 'Waiting for proposed actions.' : 'No actions proposed.'}
        </p>
      )}
      {run.result.actions.map((action) => (
        <article key={action.type} className="action-proposal">
          <div className="result-section-heading">
            <h3>
              <MessageSquareText size={16} aria-hidden="true" />
              {action.type}
            </h3>
            <PolicyLabel policy={action.policy} />
          </div>
          <p>{action.reason}</p>
          {action.draft && <blockquote className="preserve-text">{action.draft}</blockquote>}
          <p className="muted">{action.effect}</p>
          {action.replyReviewId && (
            <a
              href={
                xReplyReviewUrl(run.agentId) +
                '&replyExample=' +
                action.replyReviewId +
                '#x-reply-' +
                action.replyReviewId
              }
            >
              View draft review
            </a>
          )}
        </article>
      ))}
    </section>
  );
}

function RunResources({
  result: { toolCalls, skillVersions, mcpConnections },
}: {
  result: (typeof runs.$inferSelect)['result'];
}) {
  if (!toolCalls?.length && !skillVersions?.length && !mcpConnections?.length) return null;

  return (
    <section className="proposals" aria-label="Skills and tools">
      <div className="result-section-heading">
        <h3>Skills and tools</h3>
      </div>
      {!!skillVersions?.length && (
        <ul className="resource-meta-list">
          {skillVersions.map((skill) => (
            <li key={skill.skillId}>
              {skill.name} · v{skill.version}
              {skill.loaded ? ' · loaded' : ' · catalogue only'}
            </li>
          ))}
        </ul>
      )}
      {!!mcpConnections?.length && (
        <ul className="resource-meta-list">
          {mcpConnections.map((connection) => (
            <li key={connection.connectionId}>
              {connection.name}: {connection.status}
              {connection.error ? ` · ${connection.error}` : ''}
              {connection.tools.length
                ? ` · ${connection.tools.length} tool${connection.tools.length === 1 ? '' : 's'}`
                : ''}
            </li>
          ))}
        </ul>
      )}
      {!!toolCalls?.length && (
        <ul className="resource-meta-list">
          {toolCalls.map((call) => (
            <li
              key={`${call.tool}:${JSON.stringify(call.args)}:${call.policy}:${call.error ?? ''}`}
            >
              {call.tool} · {call.policy}
              {call.error ? ` · ${call.error}` : ''}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
