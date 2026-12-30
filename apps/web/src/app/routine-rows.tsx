import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight } from 'lucide-react';

import { saveRoutine } from '@/actions/routines';
import { type AbilityChoice, type AbilityOption, AbilityRow } from '@/app/ability-row';
import {
  type AgentRoutine,
  type AgentRoutinesInput,
  problemHref,
  type RoutineNext,
} from '@/app/agent-routines';
import { Moment } from '@/app/moment';
import { AskRoutine, ChangeScheduleTime } from '@/app/routine-actions';
import { RareRoutineSettings, RoutineSettings } from '@/app/routine-settings';
import { outOfCredits } from '@/app/routine-summary';
import { routineValues } from '@/app/routine-values';
import { ScheduleDialog } from '@/app/schedule-dialog';
import { ExternalLink } from '@/components/external-link';
import { agentLinks } from '@/lib/agent-links';
import type { FormValues } from '@/lib/form-values';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { type Outcome, outcomeLabels } from '@/lib/routine-plan';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import type { Schedule } from '@/lib/runtime/schedules/store';
import { X_CONSOLE_URL } from '@/lib/runtime/x/credits';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import type { RoutineBoard, RoutineItem, RoutineWeek } from '@/lib/server/routine-board';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';
import { routinePrice } from '@/lib/tool-prices';

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
type Routine = ReturnType<typeof channelRoutines>[number];

interface PendingDraft {
  id: string;
  actionType: string;
  draft: string | null;
  createdAt: Date;
}

export interface RoutineRowsInput extends AgentRoutinesInput {
  agentId: string;
  agentName: string;
  version: number;
  drafts: PendingDraft[];
}

function modeOptions(
  { routine, state: { byHand } }: AgentRoutine,
  mailbox: boolean,
): AbilityOption[] {
  const off = { value: 'off', label: 'Off' };
  const ask = { value: 'ask', label: 'Ask me first' };
  if (routine.id === followingRoutine) return [off, ask];
  // Its address decides whether it gets mail at all.
  if (routine.id === EMAIL_REPLY_ROUTINE && !mailbox) return [];
  return [
    ...(routine.id === EMAIL_REPLY_ROUTINE ? [] : [off]),
    ...(routine.trigger === 'inbound' ? [{ value: 'read', label: 'Only read' }] : []),
    ask,
    {
      value: 'auto',
      label: 'By itself',
      // Nothing it writes leaves while the administrator posts the replies.
      disabled: byHand,
      confirm: `It ${routine.publication ? 'publishes' : 'replies'} without asking once the agent is live.`,
    },
  ];
}

/** The steps from what comes in to what goes out, in the words of each routine. */
type Step = [count: 'found' | 'read' | 'chosen' | 'sent', name: string];
const replySteps = (found: string, read = 'Read'): Step[] => [
  ['found', found],
  ['read', read],
  ['chosen', 'Worth answering'],
  ['sent', 'Replies sent'],
];
const steps: Record<string, Step[]> = {
  [X_PUBLISH_ROUTINE]: [
    ['chosen', 'Wrote a post'],
    ['sent', 'Published'],
  ],
  [X_DISCOVERY_ROUTINE]: replySteps('Posts found', 'Read closely'),
  [X_REPLY_ROUTINE]: replySteps('Mentions and comments'),
  [X_DM_ROUTINE]: replySteps('Messages received'),
  [followingRoutine]: [
    ['chosen', 'Suggested a change'],
    ['sent', 'Changes made'],
  ],
  [EMAIL_REPLY_ROUTINE]: replySteps('Emails received'),
};

function WeekFlow({ routineId, week }: { routineId: string; week: RoutineWeek }) {
  return (
    <section className="ability-section" aria-label="The last 7 days">
      <h3>The last 7 days</h3>
      <dl className="week-counts">
        {steps[routineId]?.map(([count, name]) => (
          <div key={count}>
            <dt>{name}</dt>
            <dd>{week[count]}</dd>
          </div>
        ))}
      </dl>
      {week.filtered > 0 && <p className="muted">{week.filtered} never reached it.</p>}
    </section>
  );
}

function outcomeTone(outcome: Outcome) {
  if (outcome === 'sent') return 'ok';
  return outcome === 'review' || outcome === 'failed' ? 'attention' : 'quiet';
}

function Decision({
  agentId,
  item,
  readOnly,
}: {
  agentId: string;
  item: RoutineItem;
  readOnly: boolean;
}) {
  const label = readOnly && item.outcome === 'waiting' ? 'Only read' : outcomeLabels[item.outcome];
  return (
    <li className="decision">
      <p className="decision-heading">
        <span className="state-label" data-tone={outcomeTone(item.outcome)}>
          {label}
        </span>
        {item.author && <strong>{item.author}</strong>}
        <Moment at={item.at.toISOString()} as="distance" />
        {item.runId && (
          <Link className="text-action" href={agentLinks.run(agentId, item.runId)}>
            Details
            <span className="sr-only"> of {item.author ?? 'this run'}</span>
          </Link>
        )}
      </p>
      {item.text && <blockquote>{plainTextSnippet(item.text, 280)}</blockquote>}
      {item.draft && item.outcome !== 'skipped' && (
        <p className="decision-draft">{plainTextSnippet(item.draft, 400)}</p>
      )}
      {item.reason && <p className="decision-reason">{plainTextSnippet(item.reason, 300)}</p>}
    </li>
  );
}

/** Written and held, together with the post it answers when there is one. */
type WaitingDraft = Omit<PendingDraft, 'actionType'> & {
  author?: string | null;
  text?: string | null;
};

function WaitingDrafts({ agentId, drafts }: { agentId: string; drafts: WaitingDraft[] }) {
  if (!drafts.length) return null;
  return (
    <ul className="waiting-drafts" role="list" aria-label="Waiting for your yes">
      {drafts.slice(0, 3).map((draft) => (
        <li key={draft.id}>
          {draft.text && (
            <p className="muted">
              {draft.author}: {plainTextSnippet(draft.text, 200)}
            </p>
          )}
          <p>{draft.draft ? plainTextSnippet(draft.draft, 400) : 'A change to review'}</p>
          <span className="muted">
            Waiting for your yes, written{' '}
            <Moment at={draft.createdAt.toISOString()} as="distance" />
          </span>
          <Link className="text-action" href={agentLinks.today(agentId, 'needs-you')}>
            Review <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </li>
      ))}
      {drafts.length > 3 && (
        <li>
          <Link className="text-action" href={agentLinks.today(agentId, 'needs-you')}>
            See all {drafts.length} <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </li>
      )}
    </ul>
  );
}

function NextPosts({
  agentId,
  agentName,
  entry: { state, schedules },
  timeZone,
}: {
  agentId: string;
  agentName: string;
  entry: AgentRoutine;
  timeZone: string;
}) {
  const next = schedules.at(0);
  return (
    <div className="routine-next">
      <div>
        <p className="routine-next-time">
          {next ? (
            <>
              <Moment at={next.nextAt.toISOString()} />{' '}
              <span className="muted">
                <Moment at={next.nextAt.toISOString()} as="due" />
              </span>
            </>
          ) : (
            'When it sees a good moment'
          )}
        </p>
        <p className="muted">
          {next
            ? `It is reminded to post then, and ${state.choice === 'ask' || state.held ? 'asks for your yes' : 'publishes by itself'}. It skips the time if it has nothing worth saying.`
            : 'It chooses its own times. Add a reminder if you want posts at a fixed time.'}{' '}
          {next && (
            <Link className="person-source-link" href={agentLinks.today(agentId, 'reminders')}>
              Change the schedule
            </Link>
          )}
        </p>
      </div>
      <div className="routine-next-actions">
        {!state.problem && (
          <AskRoutine
            agentId={agentId}
            label="Ask for a post now"
            text="Please write a post for X now, if you have something worth saying."
          />
        )}
        {!next && (
          <ScheduleDialog
            agentId={agentId}
            agentName={agentName}
            timeZone={timeZone}
            routineId={X_PUBLISH_ROUTINE}
            text="Write a post for X if you have something worth saying."
          >
            Add a reminder
          </ScheduleDialog>
        )}
        {next?.owner === 'administrator' && (
          <ChangeScheduleTime
            key={next.nextAt.toISOString()}
            agentId={agentId}
            scheduleId={next.id}
            at={next.nextAt.toISOString()}
          />
        )}
      </div>
    </div>
  );
}

/** The answer to “what happens next?” in one line. */
function RoutineLine({ line }: { line: RoutineNext }) {
  if (typeof line === 'string') return line;
  return (
    <>
      Reminded <Moment at={line.at} as="sentence" />
    </>
  );
}

function lastCheck(
  { routine: { id: routineId }, state }: AgentRoutine,
  board: RoutineBoard,
  connection: XAccount['connection'],
) {
  if (routineId === X_REPLY_ROUTINE)
    return {
      at: connection?.mentionsPolledAt,
      result: [
        connection?.mentionsPollResult,
        connection?.ownRepliesPollResult,
        state.settings.monitorEngagement && connection?.quotesPollResult,
      ]
        .filter(Boolean)
        .join(' '),
    };
  if (routineId === X_DM_ROUTINE)
    return { at: connection?.dmPolledAt, result: connection?.dmPollResult };
  if (routineId === followingRoutine) return { at: board.followingCheckedAt, result: null };
}

const ask: Record<string, { label: string; text: string }> = {
  [X_DISCOVERY_ROUTINE]: {
    label: 'Ask it to look now',
    text: 'Please look for conversations on X worth joining now.',
  },
  [followingRoutine]: {
    label: 'Ask it to look now',
    text: 'Please review whom you follow on X now.',
  },
};

function NextTime({
  routine,
  reminder,
  mission,
}: {
  routine: Routine;
  reminder?: Schedule;
  mission: RoutineBoard['mission'];
}) {
  if (routine.id === EMAIL_REPLY_ROUTINE) return 'As mail arrives';
  if (routine.trigger === 'inbound') return 'As messages arrive';
  if (reminder)
    return (
      <>
        Reminded <Moment at={reminder.nextAt.toISOString()} as="sentence" />
      </>
    );
  if (mission?.status === 'awake') return 'It is working now';
  if (!mission?.wakeAt) return 'When something wakes it';
  return (
    <>
      Looks at its work <Moment at={mission.wakeAt.toISOString()} as="due" />
    </>
  );
}

function NextWork({
  agentId,
  entry,
  board,
  connection,
  emailAddress,
}: {
  agentId: string;
  entry: AgentRoutine;
  board: RoutineBoard;
  connection: XAccount['connection'];
  emailAddress?: string;
}) {
  const { routine, state, schedules } = entry;
  const last = lastCheck(entry, board, connection);
  const question = ask[routine.id];
  return (
    <div className="routine-next">
      <div>
        <p className="routine-next-time">
          <NextTime routine={routine} reminder={schedules.at(0)} mission={board.mission} />
        </p>
        <p className="muted">
          {routine.id === EMAIL_REPLY_ROUTINE ? (
            <>
              It reads what people send to <span className="email-address">{emailAddress}</span>.{' '}
              <Link className="person-source-link" href={agentLinks.email(agentId)}>
                Open the inbox
              </Link>
            </>
          ) : (
            routine.trigger !== 'inbound' && 'It decides itself when this is worth doing. '
          )}
          {last?.at && (
            <>
              Last checked <Moment at={last.at.toISOString()} as="distance" />.{' '}
            </>
          )}
          {last?.result}
        </p>
      </div>
      {question && !state.problem && (
        <div className="routine-next-actions">
          <AskRoutine agentId={agentId} {...question} />
        </div>
      )}
    </div>
  );
}

function ProblemNote({ agentId, entry }: { agentId: string; entry: AgentRoutine }) {
  const { routine, state } = entry;
  if (state.held)
    return (
      <p className="ability-note">
        It still asks first, because every {routine.publication ? 'post' : 'reply'} in this
        workspace needs a yes.
      </p>
    );
  if (!state.problem) return null;
  return (
    <div className="ability-note" data-problem>
      <p>{state.problem}.</p>
      {state.problem === outOfCredits ? (
        <ExternalLink className="text-action" href={X_CONSOLE_URL}>
          Add credits on X
        </ExternalLink>
      ) : (
        <Link className="text-action" href={problemHref(agentId, entry)}>
          Fix it <ArrowRight size={14} aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}

const number = new Intl.NumberFormat('en');

function Published({ agentId, board }: { agentId: string; board: RoutineBoard }) {
  if (!board.published.length) return null;
  return (
    <section className="ability-section" aria-label="Published posts">
      <h3>Published</h3>
      <ul className="published-posts" role="list">
        {board.published.slice(0, 6).map((post) => {
          const latest = post.metrics.at(-1);
          const counts = latest
            ? [
                [latest.impressions, 'views'],
                [latest.likes, 'likes'],
                [latest.replies, 'replies'],
                [latest.reposts, 'reposts'],
              ].flatMap(([count, name]) =>
                typeof count === 'number' ? [`${number.format(count)} ${name}`] : [],
              )
            : [];
          return (
            <li key={post.id}>
              <p>{post.text}</p>
              <p className="muted">
                {post.sentAt && <Moment at={post.sentAt.toISOString()} />}
                {' · '}
                {counts.length ? counts.join(' · ') : 'No numbers yet'}
                {post.threadPostIds?.map((id, index) => (
                  <span key={id}>
                    {' · '}
                    <ExternalLink
                      className="person-source-link"
                      href={`https://x.com/i/web/status/${id}`}
                    >
                      Part {index + 1}
                    </ExternalLink>
                  </span>
                ))}
                {post.threadPostIds?.length && post.status !== 'sent'
                  ? ' · the thread was not finished'
                  : ''}
                {post.runId && (
                  <>
                    {' · '}
                    <Link className="person-source-link" href={agentLinks.run(agentId, post.runId)}>
                      How it was written
                    </Link>
                  </>
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** What was written and waits, as far as it belongs to this routine. */
function routineDrafts(
  routine: Routine,
  drafts: PendingDraft[],
  week?: RoutineWeek,
): WaitingDraft[] {
  // Both send the same kind of reply, so only what came in tells them apart.
  if (routine.id === X_REPLY_ROUTINE || routine.id === X_DISCOVERY_ROUTINE)
    return (week?.recent ?? [])
      .filter(({ outcome }) => outcome === 'review')
      .map(({ id, draft, at, author, text }) => ({ id, draft, author, text, createdAt: at }));
  if (routine.id === followingRoutine)
    return drafts.filter(
      ({ actionType }) => actionType === 'x.follow' || actionType === 'x.unfollow',
    );
  const action = routine.id === X_PUBLISH_ROUTINE ? X_POST_ACTION : routine.action;
  return drafts.filter(({ actionType }) => actionType === action);
}

function NextSection({
  entry,
  input: { agentId, agentName, lifecycle, config, xAccount, board, emailAddress },
  drafts,
}: {
  entry: AgentRoutine;
  input: RoutineRowsInput;
  drafts: WaitingDraft[];
}) {
  const { routine, state } = entry;
  const on = state.choice !== 'off';
  const delayed = on ? board.delayed.filter((reply) => reply.routine === routine.id) : [];
  return (
    <section className="ability-section" aria-label="Next">
      <h3>Next</h3>
      {on && !canAcceptBackgroundWork(lifecycle) && (
        <p className="muted">
          {agentName} is {lifecycle}, so nothing happens yet.{' '}
          <Link className="person-source-link" href={agentLinks.today(agentId)}>
            Resume it
          </Link>
        </p>
      )}
      {on &&
        canAcceptBackgroundWork(lifecycle) &&
        (routine.id === X_PUBLISH_ROUTINE ? (
          <NextPosts
            agentId={agentId}
            agentName={agentName}
            entry={entry}
            timeZone={agentTimeZone(config)}
          />
        ) : (
          <NextWork
            agentId={agentId}
            entry={entry}
            board={board}
            connection={xAccount.connection}
            emailAddress={emailAddress}
          />
        ))}
      {delayed.map((reply) => (
        <p key={reply.id} className="routine-delayed">
          {reply.text} <Moment at={reply.at.toISOString()} as="due" />
        </p>
      ))}
      <WaitingDrafts agentId={agentId} drafts={drafts} />
    </section>
  );
}

function RoutinePanel({
  entry,
  input,
  values,
  drafts,
}: {
  entry: AgentRoutine;
  input: RoutineRowsInput;
  values: FormValues;
  drafts: WaitingDraft[];
}) {
  const { agentId, config, xAccount, board } = input;
  const { routine, state } = entry;
  const on = state.choice !== 'off';
  const publishing = routine.id === X_PUBLISH_ROUTINE;
  const week = board.weeks.get(routine.id);
  // What waits is under Next, and published posts have a list of their own.
  const decided = week?.recent.filter(
    ({ outcome }) => outcome !== 'review' && !(publishing && outcome === 'sent'),
  );
  const settings = { agentId, routine, state, config, connection: xAccount.connection, values };
  return (
    <>
      <ProblemNote agentId={agentId} entry={entry} />
      {(on || drafts.length > 0) && <NextSection entry={entry} input={input} drafts={drafts} />}
      <section className="ability-section" aria-label="How it works">
        <h3>How it works</h3>
        <RoutineSettings {...settings} />
        <RareRoutineSettings {...settings} />
        {routine.id === followingRoutine && (
          <Link className="person-source-link" href={agentLinks.following(agentId)}>
            See who it follows
          </Link>
        )}
      </section>
      {week && <WeekFlow routineId={routine.id} week={week} />}
      {decided?.length ? (
        <section className="ability-section" aria-label="What it decided">
          <h3>{publishing ? 'Posts it did not publish' : 'What it decided'}</h3>
          <ul className="decisions" role="list">
            {decided.map((item) => (
              <Decision
                key={item.id}
                agentId={agentId}
                item={item}
                readOnly={state.choice === 'read'}
              />
            ))}
          </ul>
        </section>
      ) : (
        on && !week && <p className="muted">Nothing in the last 7 days.</p>
      )}
      {publishing && <Published agentId={agentId} board={board} />}
    </>
  );
}

const sentName: Record<string, [one: string, many: string]> = {
  [X_PUBLISH_ROUTINE]: ['post', 'posts'],
  [followingRoutine]: ['change', 'changes'],
};

/** The one thing worth knowing about a routine without opening it. */
function rowLine(
  { routine, state, line }: AgentRoutine,
  lifecycle: AgentRoutinesInput['lifecycle'],
  waiting: number,
  sent = 0,
): ReactNode {
  if (state.choice === 'off') return undefined;
  if (state.problem) return state.problem;
  if (waiting) return `${waiting} waiting for your yes`;
  if (state.held) return 'Asks first, as this workspace requires';
  if (!canAcceptBackgroundWork(lifecycle)) return <RoutineLine line={line} />;
  if (state.byHand) return 'You post the replies';
  if (sent) {
    const [one, many] = sentName[routine.id] ?? ['reply', 'replies'];
    return `${sent} ${sent === 1 ? one : many} this week`;
  }
  return <RoutineLine line={line} />;
}

/** The kinds of work the agent does on its own, one row each. */
export function RoutineRows({
  routines,
  ...input
}: RoutineRowsInput & { routines: AgentRoutine[] }) {
  const enabledTools = new Set(input.enabledTools);
  return routines.map((entry) => {
    const { routine, state } = entry;
    const week = input.board.weeks.get(routine.id);
    const drafts = routineDrafts(routine, input.drafts, week);
    const values = routineValues({
      agentId: input.agentId,
      version: input.version,
      routine,
      state,
      config: input.config,
      enabledTools,
    });
    const options = modeOptions(entry, input.emailAddress !== undefined);
    const choice: AbilityChoice | undefined = options.length
      ? {
          value: state.choice,
          options,
          name: 'choice',
          values: [...values, ['chosen', 'on']],
          action: saveRoutine,
        }
      : undefined;
    return (
      <AbilityRow
        key={routine.id}
        id={routine.id}
        title={state.title}
        description={state.description}
        line={rowLine(entry, input.lifecycle, drafts.length, week?.sent)}
        problem={Boolean(state.problem)}
        choice={choice}
        price={routinePrice(routine.id)}
      >
        <RoutinePanel entry={entry} input={input} values={values} drafts={drafts} />
      </AbilityRow>
    );
  });
}
