import Link from 'next/link';

import { Inbox } from 'lucide-react';

import { ApprovalSourcePost } from '@/app/approval-source-post';
import { FollowingProposal } from '@/app/following-proposal';
import { ProposalReviewCard } from '@/app/proposal-review-card';
import { SendingOffNotice } from '@/app/sending-off-notice';
import { EmptyState } from '@/components/empty-state';
import { agentLinks } from '@/lib/agent-links';
import { requestText } from '@/lib/approvals/request-text';
import type { LifecycleState } from '@/lib/lifecycle';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import type { AgentReview } from '@/lib/server/approval-queries';

export function ProposalReview({
  agentId,
  reviews,
  lifecycle,
  globalPaused,
}: {
  agentId: string;
  reviews: AgentReview[];
  lifecycle: LifecycleState;
  globalPaused: boolean;
}) {
  const waiting = reviews.filter((proposal) => proposal.status === 'pending').length;
  return (
    <section className="access-workbench" aria-labelledby="proposal-review-title">
      <div className="editor-section-heading">
        <h2 id="proposal-review-title">Approvals</h2>
        <p className="muted">
          {waiting === 0
            ? 'Nothing is waiting for you.'
            : `${waiting} ${waiting === 1 ? 'request is' : 'requests are'} waiting for your yes or no.`}
        </p>
        <nav className="history-shortcuts" aria-label="Related approvals">
          <Link href={agentLinks.abilities(agentId, 'approvals')}>Choose what it asks about</Link>
          <Link href={`/approvals?agent=${agentId}`}>Decide several at once</Link>
        </nav>
      </div>
      {globalPaused && waiting > 0 && <SendingOffNotice />}
      {reviews.length === 0 ? (
        <EmptyState icon={<Inbox size={24} />}>
          When this agent needs your yes before it acts, the request appears here.
        </EmptyState>
      ) : (
        <ul className="policy-records" aria-label="Requests, waiting ones first">
          {reviews.map((proposal) => {
            const origin = agentLinks.origin(agentId, proposal);
            return (
              <li id={`proposal-${proposal.id}`} key={proposal.id}>
                <div className="approvals-row-meta">
                  <h3 className="approvals-request">
                    {proposal.status === 'pending' ? 'Wants to ' : 'Wanted to '}
                    {requestText({
                      actionType: proposal.actionType,
                      recipients: proposal.recipients,
                      author: proposal.sourcePost?.author,
                      authorId: proposal.sourcePost?.authorId,
                      introduces: proposal.introduces,
                    })}
                  </h3>
                  {proposal.status !== 'pending' && (
                    <span className="state-label">
                      {proposal.status === 'approved'
                        ? 'Approved'
                        : proposal.status === 'rejected'
                          ? 'Rejected'
                          : proposal.status}
                    </span>
                  )}
                </div>
                {proposal.reason && <p>{proposal.reason}</p>}
                {proposal.introductionId && (
                  <Link href={`/people/introductions/${proposal.introductionId}`}>
                    What each person agreed to
                  </Link>
                )}
                {proposal.actionType === EMAIL_INTRODUCTION_ACTION && (
                  <>
                    <p className="wrap-break-word">To {proposal.recipients.join(', ')}</p>
                    <p className="wrap-break-word">Subject {proposal.subject}</p>
                  </>
                )}
                <FollowingProposal
                  account={proposal.followingAccount}
                  evidence={proposal.followingEvidence}
                  recipients={proposal.recipients}
                />
                <ApprovalSourcePost post={proposal.sourcePost} />
                {proposal.status === 'pending' ? (
                  <ProposalReviewCard
                    agentId={agentId}
                    proposal={proposal}
                    lifecycle={lifecycle}
                    globalPaused={globalPaused}
                  />
                ) : (
                  proposal.draft && (
                    <blockquote className="approvals-preview">{proposal.draft}</blockquote>
                  )
                )}
                {proposal.reviewedBy && (
                  <p className="field-hint">Decided by {proposal.reviewedBy}</p>
                )}
                {origin && (
                  <Link className="person-source-link" href={origin}>
                    See how it got here
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
