'use client';

import { useId, useState, useTransition } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { reviewProposal } from '@/actions/policy';
import { ApprovalDraftField } from '@/app/approval-draft-field';
import { TregWritePreview } from '@/app/treg-write-preview';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { agentLinks } from '@/lib/agent-links';
import {
  approvalBlockReason,
  clarifyApprovalError,
  sendingOff,
} from '@/lib/approvals/block-reason';
import { hasMessage } from '@/lib/approvals/request-text';
import type { LifecycleState } from '@/lib/lifecycle';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import type { TregWriteReview } from '@/lib/treg';

function invalidOriginalDraft(actionType: string, draft: string) {
  return actionType === X_POST_ACTION && !parsePublication(draft, true);
}

function ReviewNotice({ error, blockReason }: { error?: string; blockReason: string | null }) {
  if (error)
    return (
      <p role="alert" className="form-error">
        {error}
      </p>
    );
  // The page already says above the list that sending is off.
  if (!blockReason || blockReason === sendingOff) return null;
  return (
    <p role="status" className="approvals-blocked">
      {blockReason}
    </p>
  );
}

export function ProposalReviewCard({
  agentId,
  proposal,
  lifecycle,
  globalPaused,
}: {
  agentId: string;
  proposal: {
    id: string;
    tregWriteReview?: TregWriteReview | null;
    dmThreadId?: string | null;
    actionType: string;
    richDraft?: boolean;
    draft: string | null;
    status: string | null;
  };
  lifecycle: LifecycleState;
  globalPaused: boolean;
}) {
  const readOnly =
    Boolean(proposal.tregWriteReview) ||
    ['x.follow', 'x.unfollow', INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION].includes(
      proposal.actionType,
    );
  const draftId = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [draft, setDraft] = useState(proposal.draft ?? '');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const blockReason = approvalBlockReason({
    lifecycle,
    globalPaused,
    actionType: proposal.actionType,
  });

  function review(decision: 'approved' | 'rejected') {
    if (decision === 'approved' && blockReason) {
      setError(blockReason);
      toast(blockReason, { variant: 'error' });
      return;
    }
    const form = new FormData();
    form.set('agentId', agentId);
    form.set('intentId', proposal.id);
    form.set('decision', decision);
    if (decision === 'approved' && !readOnly) {
      form.set('draft', draft);
    }
    startTransition(async () => {
      setError(undefined);
      try {
        const result = await reviewProposal(form);
        if ('error' in result) {
          const message = clarifyApprovalError(result.error);
          setError(message);
          toast(message, { variant: 'error' });
          return;
        }
        toast(result.message || (decision === 'approved' ? 'Approved' : 'Rejected'));
        router.refresh();
      } catch {
        const message = 'Review could not be saved. Try again.';
        setError(message);
        toast(message, { variant: 'error' });
      }
    });
  }

  if (proposal.actionType === 'x_dm.reply')
    return (
      <Link href={agentLinks.dms(agentId, { thread: proposal.dmThreadId, intent: proposal.id })}>
        Review in X DMs
      </Link>
    );
  const approveDisabled =
    pending || Boolean(blockReason) || invalidOriginalDraft(proposal.actionType, draft);
  const approveButton = (
    <Button
      type="button"
      size="sm"
      disabled={approveDisabled}
      aria-disabled={approveDisabled}
      title={blockReason ?? undefined}
      onClick={() => {
        review('approved');
      }}
    >
      {pending ? 'Working…' : 'Approve'}
    </Button>
  );

  return (
    <div className="proposal-review-card">
      {proposal.tregWriteReview ? (
        <TregWritePreview review={proposal.tregWriteReview} />
      ) : readOnly ? (
        proposal.draft && <blockquote className="approvals-preview">{proposal.draft}</blockquote>
      ) : (
        hasMessage(proposal.actionType, proposal.draft) && (
          <ApprovalDraftField
            id={draftId}
            actionType={proposal.actionType}
            richDraft={proposal.richDraft}
            draft={draft}
            readOnly={pending}
            onChange={setDraft}
          />
        )
      )}
      <ReviewNotice error={error} blockReason={blockReason} />
      <div className="form-actions">
        {blockReason ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="form-actions-disabled-wrap">{approveButton}</span>
            </TooltipTrigger>
            <TooltipContent>{blockReason}</TooltipContent>
          </Tooltip>
        ) : (
          approveButton
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-destructive hover:bg-destructive/10"
          disabled={pending}
          onClick={() => {
            review('rejected');
          }}
        >
          {pending ? 'Working…' : 'Reject'}
        </Button>
      </div>
    </div>
  );
}
