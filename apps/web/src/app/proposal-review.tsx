import Link from 'next/link';

import { Inbox } from 'lucide-react';

import { ApprovalSourcePost } from '@/app/approval-source-post';
import { FollowingProposal } from '@/app/following-proposal';
import { ProposalReviewCard } from '@/app/proposal-review-card';
import { SendingOffNotice } from '@/app/sending-off-notice';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { requestText } from '@/lib/approvals/request-text';
import type { LifecycleState } from '@/lib/lifecycle';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import { originQuery } from '@/lib/session-display';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

export function ProposalReview({
  agentId,
  reviews,
  lifecycle,
  globalPaused,
}: {
  agentId: string;
  reviews: Workspace['reviews'];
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
          <Link href={`/agents/${agentId}?tab=access&access=approvals`}>
            Choose what it asks about
          </Link>
          <Link href={`/approvals?agent=${agentId}`}>Decide several at once</Link>
        </nav>
      </div>
      {globalPaused && waiting > 0 && <SendingOffNotice />}
      {reviews.length === 0 ? (
        <Empty className="border border-border py-10 md:py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No requests yet</EmptyTitle>
            <EmptyDescription>
              When this agent needs your yes before it acts, the request appears here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul className="policy-records" aria-label="Requests, waiting ones first">
          {reviews.map((proposal) => {
            const origin = originQuery(proposal);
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
                  <Link className="person-source-link" href={`/agents/${agentId}${origin}`}>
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
