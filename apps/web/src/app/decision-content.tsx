import Link from 'next/link';

import { ApprovalSourcePost } from '@/app/approval-source-post';
import { FollowingProposal } from '@/app/following-proposal';
import { PublicationPreview } from '@/app/publication-preview';
import { TregWritePreview } from '@/app/treg-write-preview';
import { hasMessage, requestText } from '@/lib/approvals/request-text';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import type { ApprovalItem } from '@/lib/server/approval-queries';

/** What the agent asks to do, written to follow "wants to". */
export function describeRequest(item: ApprovalItem) {
  return requestText({
    actionType: item.tregWriteReview?.operation ?? item.actionType,
    recipients: item.recipients,
    author: item.sourcePost?.author,
    authorId: item.sourcePost?.authorId,
    introduces: item.introduces,
  });
}

/** The exact words that would go out. */
function DraftText({ item }: { item: ApprovalItem }) {
  if (item.tregWriteReview) return <TregWritePreview review={item.tregWriteReview} />;
  if (!hasMessage(item.actionType, item.draft)) return null;
  if (item.richDraft && item.draft) return <PublicationPreview draft={item.draft} />;
  return item.draft?.trim() ? (
    <blockquote className="decision-text">{item.draft}</blockquote>
  ) : (
    <p className="decision-reason">Nothing written yet.</p>
  );
}

/** Everything a decision rests on: why the agent asks, what it answers and what it wrote. */
export function DecisionContent({
  item,
  showDraft = true,
}: {
  item: ApprovalItem;
  showDraft?: boolean;
}) {
  return (
    <>
      {item.reason && <p className="decision-reason">{item.reason}</p>}
      {item.introductionId && (
        <Link className="decision-link" href={`/people/introductions/${item.introductionId}`}>
          What each person agreed to
        </Link>
      )}
      <FollowingProposal
        account={item.followingAccount}
        evidence={item.followingEvidence}
        recipients={item.recipients}
      />
      <ApprovalSourcePost post={item.sourcePost} />
      {item.actionType === EMAIL_INTRODUCTION_ACTION && (
        <dl className="decision-envelope">
          <div>
            <dt>To</dt>
            <dd>{item.recipients.join(', ')}</dd>
          </div>
          <div>
            <dt>Subject</dt>
            <dd>{item.subject}</dd>
          </div>
        </dl>
      )}
      {showDraft && <DraftText item={item} />}
    </>
  );
}
