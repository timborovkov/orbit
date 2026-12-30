import { Conversation, ConversationDetails, ConversationTurn } from '@/app/conversation';
import { ReplyDecision } from '@/app/reply-decision';
import { agentLinks } from '@/lib/agent-links';
import { approvalBlockReason } from '@/lib/approvals/block-reason';
import { dmFooter } from '@/lib/runtime/x/dm/input';
import type { AgentView } from '@/lib/server/agent-queries';
import type { getDmConversation } from '@/lib/server/x-dm';

type Thread = NonNullable<Awaited<ReturnType<typeof getDmConversation>>>;
type Direct = Thread['messages'][number];

const answerStates: Record<string, { label: string; tone?: string }> = {
  pending: { label: 'Waiting for you', tone: 'attention' },
  queued: { label: 'Queued' },
  approved: { label: 'Queued' },
  sending: { label: 'Sending' },
  sent: { label: 'Sent', tone: 'ok' },
  failed: { label: 'Not delivered', tone: 'problem' },
  blocked: { label: 'Not sent' },
  rejected: { label: 'Rejected' },
  Draft: { label: 'Draft, not sent' },
};

const withoutFooter = (draft: string) => draft.replace(/\s*Reply STOP to opt out\.$/, '');

/** Private messages with one person on X. */
export function DmConversation({
  thread,
  view: { agent, globalPaused },
  stopped,
}: {
  thread: Thread;
  view: AgentView;
  stopped: boolean;
}) {
  const page = (messagePage: number) =>
    agentLinks.dms(agent.id, { thread: thread.selected, messagePage });
  const answers = new Set(
    thread.messages.flatMap(({ draft, status }) => (draft && status === 'sent' ? [draft] : [])),
  );
  return (
    <Conversation
      agentId={agent.id}
      title={thread.peer.name}
      about={
        thread.peer.optedOut ? 'Messages on X. They asked not to be contacted.' : 'Messages on X'
      }
      personId={thread.peer.personId}
      contact={stopped || thread.peer.optedOut ? undefined : thread.peer.contact}
      older={thread.moreMessages ? page(thread.messagePage + 1) : undefined}
      newer={thread.messagePage > 1 ? page(thread.messagePage - 1) : undefined}
    >
      {thread.messages
        // X lists what Orbit sent once more, as a message of the account.
        .filter((message) => !(message.self && answers.has(message.body)))
        .map((message) => (
          <DmExchange
            key={message.id}
            agent={agent}
            peer={thread.peer.name}
            message={message}
            blocked={blockReason(message, agent, globalPaused)}
          />
        ))}
    </Conversation>
  );
}

function blockReason(message: Direct, agent: AgentView['agent'], globalPaused: boolean) {
  const reason = approvalBlockReason({ lifecycle: agent.lifecycle, globalPaused });
  if (reason) return reason;
  if (agent.lifecycle !== 'live') return `Make ${agent.name} live before you approve this message.`;
  return message.can_review
    ? null
    : 'It cannot be sent any more: the X connection, its rules or the person’s wish changed.';
}

function DmExchange({
  agent,
  peer,
  message,
  blocked,
}: {
  agent: AgentView['agent'];
  peer: string;
  message: Direct;
  blocked: string | null;
}) {
  const at = new Date(message.occurred_at).toISOString();
  return (
    <>
      <ConversationTurn
        own={message.self}
        who={message.self ? agent.name : peer}
        at={at}
        text={message.body}
      >
        {!message.draft && message.reason && <p className="muted">{message.reason}</p>}
      </ConversationTurn>
      {message.draft && (
        <ConversationTurn
          own
          id={message.intent_id ? `dm-${message.intent_id}` : undefined}
          who={agent.name}
          state={answerStates[message.status] ?? { label: message.status, tone: 'problem' }}
          text={message.status === 'pending' ? undefined : message.draft}
        >
          {message.intent_id && message.status === 'pending' && (
            <ReplyDecision
              agentId={agent.id}
              intentId={message.intent_id}
              dmThreadId={message.thread_id}
              draft={withoutFooter(message.draft)}
              footer={dmFooter}
              blocked={blocked}
            />
          )}
          {message.reason && <p className="muted">{message.reason}</p>}
          {message.provider_id && (
            <ConversationDetails>
              <p className="muted">X message ID {message.provider_id}</p>
            </ConversationDetails>
          )}
        </ConversationTurn>
      )}
    </>
  );
}
