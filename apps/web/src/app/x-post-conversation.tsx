import Link from 'next/link';

import { Conversation, ConversationDetails, ConversationTurn } from '@/app/conversation';
import { XReplyDecision } from '@/app/x-reply-decision';
import { ExternalLink } from '@/components/external-link';
import { agentLinks } from '@/lib/agent-links';
import type { AgentView } from '@/lib/server/agent-queries';
import type { XReplyConversation } from '@/lib/server/manual-x-reply-reviews';

type Draft = XReplyConversation['drafts'][number];

const onX = (postId: string) => `https://x.com/i/web/status/${postId}`;

/** A post on X and the replies to it, which the administrator posts by hand. */
export function XPostConversation({
  agent,
  post,
  stopped,
}: {
  agent: AgentView['agent'];
  post: XReplyConversation;
  stopped: boolean;
}) {
  return (
    <Conversation
      agentId={agent.id}
      title={post.author}
      about="A post on X. You post the reply yourself."
      contact={stopped ? undefined : post.contact}
    >
      <ConversationTurn who={post.author} text={post.source}>
        <p className="feed-links">
          <ExternalLink className="person-source-link" href={onX(post.postId)}>
            See the post on X
          </ExternalLink>
          {post.threadId !== post.postId && (
            <ExternalLink className="person-source-link" href={onX(post.threadId)}>
              See the whole thread on X
            </ExternalLink>
          )}
        </p>
      </ConversationTurn>
      {post.drafts.toReversed().map((draft) => (
        <ConversationTurn
          key={draft.id}
          own
          id={`x-reply-${draft.id}`}
          who={agent.name}
          at={draft.createdAt.toISOString()}
          state={draftState(draft)}
          text={draft.outcome && (draft.outcome.finalText ?? draft.edited ?? draft.original)}
        >
          {draft.outcome ? (
            <Outcome outcome={draft.outcome} />
          ) : (
            <XReplyDecision key={draft.revision} agentId={agent.id} draft={draft} />
          )}
          <DraftDetails agentId={agent.id} draft={draft} />
        </ConversationTurn>
      ))}
    </Conversation>
  );
}

function draftState({ outcome, openedAt }: Draft) {
  if (!outcome) return { label: openedAt ? 'Opened on X' : 'Waiting for you', tone: 'attention' };
  return {
    posted: { label: 'Posted by you', tone: 'ok' },
    rejected: { label: 'Rejected' },
    dismissed: { label: 'Removed' },
  }[outcome.status];
}

function Outcome({ outcome }: { outcome: NonNullable<Draft['outcome']> }) {
  const reason =
    outcome.category &&
    { conversation: 'Wrong conversation', wording: 'Poor wording' }[outcome.category];
  return (
    <>
      {(reason || outcome.note) && (
        <p className="muted">{[reason, outcome.note].filter(Boolean).join(': ')}</p>
      )}
      {outcome.publishedPostId && (
        <ExternalLink className="person-source-link" href={onX(outcome.publishedPostId)}>
          See your reply on X
        </ExternalLink>
      )}
    </>
  );
}

function DraftDetails({ agentId, draft }: { agentId: string; draft: Draft }) {
  const shown = draft.outcome?.finalText ?? draft.edited;
  const source = draft.runId
    ? agentLinks.run(agentId, draft.runId)
    : draft.sessionId && agentLinks.activity(agentId);
  if (!draft.rationale && !shown && !source) return null;
  return (
    <ConversationDetails>
      {draft.rationale && <Part label="Why it answers">{draft.rationale}</Part>}
      {shown && shown.trim() !== draft.original.trim() && (
        <Part label="What it wrote first">{draft.original}</Part>
      )}
      {draft.edited && shown !== draft.edited && (
        <Part label="Your edit in Orbit">{draft.edited}</Part>
      )}
      {draft.outcome?.status === 'posted' && (
        <p className="muted">You said it is posted. Orbit did not check it on X.</p>
      )}
      {source && (
        <Link className="person-source-link" href={source}>
          See how it got here
        </Link>
      )}
    </ConversationDetails>
  );
}

function Part({ label, children }: { label: string; children: string }) {
  return (
    <div>
      <p className="muted">{label}</p>
      <p className="conversation-text">{children}</p>
    </div>
  );
}
