import { Conversation, ConversationDetails, ConversationTurn } from '@/app/conversation';
import { KnowledgeCitations } from '@/app/knowledge-citations';
import { MemoryCitations } from '@/app/memory-citations';
import { ReplyDecision } from '@/app/reply-decision';
import { SaveCaseForm } from '@/app/save-evaluation-case-form';
import { agentLinks } from '@/lib/agent-links';
import { approvalBlockReason } from '@/lib/approvals/block-reason';
import type { AgentView } from '@/lib/server/agent-queries';
import type { getEmailInbox } from '@/lib/server/email-queries';

type Inbox = Awaited<ReturnType<typeof getEmailInbox>>;
type Email = Inbox['messages'][number];

/** An email conversation with the answers of the agent between the messages. */
export function EmailConversation({
  inbox,
  view: { agent, globalPaused },
  stopped,
}: {
  inbox: Inbox;
  view: AgentView;
  stopped: boolean;
}) {
  const last = inbox.messages.at(-1);
  if (!last) return null;
  const page = (messagePage: number) =>
    agentLinks.email(agent.id, { thread: inbox.selectedId, messagePage });
  return (
    <Conversation
      agentId={agent.id}
      title={last.subject || '(No subject)'}
      about={stopped ? `${last.sender}. Nobody contacts them any more.` : last.sender}
      personId={last.personId}
      contact={stopped ? undefined : last.sender}
      older={inbox.hasOlderMessages ? page(inbox.messagePage + 1) : undefined}
      newer={inbox.messagePage > 1 ? page(inbox.messagePage - 1) : undefined}
    >
      {inbox.messages.map((message) => (
        <EmailExchange
          key={message.id}
          agent={agent}
          message={message}
          subject={message.subject === last.subject ? null : message.subject}
          blocked={approvalBlockReason({ lifecycle: agent.lifecycle, globalPaused })}
        />
      ))}
    </Conversation>
  );
}

/** One message and what the agent answered to it. */
function EmailExchange({
  agent,
  message,
  subject,
  blocked,
}: {
  agent: AgentView['agent'];
  message: Email;
  subject: string | null;
  blocked: string | null;
}) {
  const { draft, review, sendOutcome } = message;
  const answer = review?.draft ?? draft?.answer;
  const answered = Boolean(answer) || Boolean(sendOutcome);
  return (
    <>
      <ReceivedEmail agentId={agent.id} message={message} subject={subject} answered={answered} />
      {answered && (
        <ConversationTurn
          own
          id={review ? `answer-${review.intentId}` : undefined}
          who={agent.name}
          state={answerState(message)}
          text={review?.status === 'pending' ? undefined : answer}
        >
          {review?.status === 'pending' && answer && (
            <ReplyDecision
              agentId={agent.id}
              intentId={review.intentId}
              draft={answer}
              blocked={blocked}
              note={
                agent.lifecycle === 'live'
                  ? undefined
                  : `It goes out once ${agent.name} is live and sending is on.`
              }
            />
          )}
          {sendOutcome?.reason && <p className="muted">{sendOutcome.reason}</p>}
          <AnswerDetails agentId={agent.id} message={message} />
        </ConversationTurn>
      )}
    </>
  );
}

function ReceivedEmail({
  agentId,
  message,
  subject,
  answered,
}: {
  agentId: string;
  message: Email;
  subject: string | null;
  answered: boolean;
}) {
  return (
    <ConversationTurn
      id={`message-${message.id}`}
      who={message.sender}
      at={message.receivedAt.toISOString()}
      state={
        answered
          ? undefined
          : { label: message.status, tone: message.status === 'Failed' ? 'problem' : 'quiet' }
      }
    >
      {message.senderAuthentication === 'fail' && (
        <p className="conversation-warning" role="note">
          Unverified sender. The sending domain’s checks failed, so this may not be from the address
          shown.
        </p>
      )}
      {subject && <p className="conversation-subject">{subject}</p>}
      {message.body && <p className="conversation-text">{message.body}</p>}
      {!message.sendOutcome && message.detail && <p className="muted">{message.detail}</p>}
      {message.body && (
        <SaveCaseForm
          agentId={agentId}
          sourceKind="email"
          sourceId={message.id}
          defaultTitle={message.subject || message.body.slice(0, 80)}
          trigger={
            <button type="button" className="conversation-aside">
              Save as a test case
            </button>
          }
        />
      )}
    </ConversationTurn>
  );
}

function answerState({ review, sendOutcome }: Email) {
  if (sendOutcome)
    return {
      label: sendOutcome.label,
      tone: { sent: 'ok', failed: 'problem', blocked: 'quiet', queued: 'quiet', sending: 'quiet' }[
        sendOutcome.status
      ],
    };
  if (review?.status === 'pending') return { label: 'Waiting for you', tone: 'attention' };
  return { label: 'Draft, not sent' };
}

function AnswerDetails({
  agentId,
  message: { draft, sendOutcome },
}: {
  agentId: string;
  message: Email;
}) {
  const sources = draft?.sources ?? [];
  const memories = draft?.memories ?? [];
  if (!sources.length && !memories.length && !sendOutcome?.providerMessageId) return null;
  return (
    <ConversationDetails>
      <KnowledgeCitations agentId={agentId} sources={sources} />
      <MemoryCitations agentId={agentId} references={memories} />
      {sendOutcome?.providerMessageId && (
        <p className="muted">Message ID {sendOutcome.providerMessageId}</p>
      )}
    </ConversationDetails>
  );
}
