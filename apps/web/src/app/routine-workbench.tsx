import Link from 'next/link';

import { ArrowRight } from 'lucide-react';

import { saveChannelGrant, saveFeedGrant } from '@/actions/policy';
import { type AgentRoutine, type AgentRoutinesInput, problemHref } from '@/app/agent-routines';
import { Moment } from '@/app/moment';
import { type PostSlot, PostWeek } from '@/app/post-week';
import { AskRoutine, ChangeScheduleTime } from '@/app/routine-actions';
import { RoutineBrowser, type RoutineEntry } from '@/app/routine-browser';
import { RoutineLine } from '@/app/routine-links';
import { type ModeOption, RoutineMode } from '@/app/routine-mode';
import { RoutineSettings } from '@/app/routine-settings';
import { routineValues } from '@/app/routine-values';
import { ScheduleDialog } from '@/app/schedule-dialog';
import { SettingSwitch } from '@/app/setting-switch';
import { ExternalLink } from '@/components/external-link';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { laterTimes, type Outcome, outcomeLabels } from '@/lib/routine-plan';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import type { channelRoutines } from '@/lib/runtime/channels/registry';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import type { Schedule } from '@/lib/runtime/schedules/store';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import type { RoutineBoard, RoutineItem, RoutineWeek } from '@/lib/server/routine-board';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
type Routine = ReturnType<typeof channelRoutines>[number];

interface PendingDraft {
  id: string;
  actionType: string;
  draft: string | null;
  createdAt: Date;
}

interface WorkbenchInput extends AgentRoutinesInput {
  agentId: string;
  agentName: string;
  version: number;
  drafts: PendingDraft[];
}

function modeOptions(routine: Routine, mailbox: boolean): ModeOption[] {
  const off = { value: 'off', label: 'Off', hint: 'It leaves this alone.' } as const;
  if (routine.id === EMAIL_REPLY_ROUTINE && !mailbox) return [off];
  if (routine.id === followingRoutine)
    return [off, { value: 'ask', label: 'Ask me first', hint: 'You approve every change.' }];
  const thing = routine.publication ? 'post' : 'reply';
  return [
    // Its address decides whether it gets mail at all.
    ...(routine.id === EMAIL_REPLY_ROUTINE ? [] : [off]),
    ...(routine.trigger === 'inbound'
      ? [
          {
            value: 'read' as const,
            label: 'Only read',
            hint: 'It keeps the messages in Inbox and never answers.',
          },
        ]
      : []),
    {
      value: 'ask',
      label: 'Ask me first',
      hint: `It writes each ${thing} and waits for your yes.`,
    },
    {
      value: 'auto',
      label: 'By itself',
      hint: `It ${routine.publication ? 'publishes' : 'replies'} without asking once the agent is live.`,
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
    <section className="routine-section" aria-label="The last 7 days">
      <h3>The last 7 days</h3>
      <ol className="routine-flow">
        {steps[routineId]?.map(([count, name]) => (
          <li key={count}>
            <strong>{week[count]}</strong>
            <span>{name}</span>
          </li>
        ))}
      </ol>
      {week.filtered > 0 && (
        <p className="muted">
          {week.filtered} {week.filtered === 1 ? 'was' : 'were'} skipped by your filters before it
          read them.
        </p>
      )}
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
          <Link className="text-action" href={`/agents/${agentId}?run=${item.runId}`}>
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
          <Link className="text-action" href={`/agents/${agentId}?tab=approvals`}>
            Review <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </li>
      ))}
      {drafts.length > 3 && (
        <li>
          <Link className="text-action" href={`/agents/${agentId}?tab=approvals`}>
            See all {drafts.length} <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </li>
      )}
    </ul>
  );
}

function postSlots(
  agentId: string,
  board: RoutineBoard,
  schedules: Schedule[],
  timeZone: string,
  now: Date,
): PostSlot[] {
  const until = new Date(now.getTime() + 5 * 86_400_000);
  const slot = (at: Date, state: PostSlot['state'], id: string, href?: string) => ({
    id,
    at: at.toISOString(),
    state,
    href,
  });
  return [
    ...board.published
      .toReversed()
      .flatMap(({ id, sentAt, runId }) =>
        sentAt
          ? [slot(sentAt, 'sent', id, runId ? `/agents/${agentId}?run=${runId}` : undefined)]
          : [],
      ),
    ...schedules.flatMap(({ id, nextAt, cadence }) => [
      slot(nextAt, 'planned', id),
      ...laterTimes(nextAt, cadence, timeZone, until).map((at) =>
        slot(at, 'likely', `${id}:${at.toISOString()}`),
      ),
    ]),
  ];
}

function NextPosts({
  agentId,
  agentName,
  entry: { state, schedules },
  board,
  timeZone,
  now,
}: {
  agentId: string;
  agentName: string;
  entry: AgentRoutine;
  board: RoutineBoard;
  timeZone: string;
  now: Date;
}) {
  const next = schedules.at(0);
  return (
    <>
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
              <Link className="person-source-link" href={`/agents/${agentId}?tab=schedules`}>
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
      <PostWeek slots={postSlots(agentId, board, schedules, timeZone, now)} />
    </>
  );
}

function lastCheck(routineId: string, board: RoutineBoard, connection: XAccount['connection']) {
  if (routineId === X_REPLY_ROUTINE)
    return {
      at: connection?.mentionsPolledAt,
      result: [connection?.mentionsPollResult, connection?.ownRepliesPollResult]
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

function NextWork({
  agentId,
  entry: { routine, state, schedules },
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
  const { mission } = board;
  const last = lastCheck(routine.id, board, connection);
  const next = schedules.at(0);
  const question = ask[routine.id];
  return (
    <div className="routine-next">
      <div>
        <p className="routine-next-time">
          {routine.trigger === 'inbound' ? (
            routine.id === EMAIL_REPLY_ROUTINE ? (
              'As mail arrives'
            ) : (
              'As messages arrive'
            )
          ) : next ? (
            <>
              Reminded <Moment at={next.nextAt.toISOString()} as="sentence" />
            </>
          ) : mission?.status === 'awake' ? (
            'It is working now'
          ) : mission?.wakeAt ? (
            <>
              Looks at its work <Moment at={mission.wakeAt.toISOString()} as="due" />
            </>
          ) : (
            'When something wakes it'
          )}
        </p>
        <p className="muted">
          {routine.id === EMAIL_REPLY_ROUTINE ? (
            <>
              It reads what people send to <span className="email-address">{emailAddress}</span>.{' '}
              <Link className="person-source-link" href={`/agents/${agentId}?tab=email`}>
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
      <p className="routine-note">
        It still asks first, because every {routine.publication ? 'post' : 'reply'} in this
        workspace needs a yes. <Link href="/settings">Change it in Settings</Link>.
      </p>
    );
  if (!state.problem) return null;
  return (
    <div className="routine-note" data-tone="problem">
      <p>{state.problem}.</p>
      <Link className="text-action" href={problemHref(agentId, entry)}>
        Fix it <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </div>
  );
}

const number = new Intl.NumberFormat('en');

function Published({ agentId, board }: { agentId: string; board: RoutineBoard }) {
  if (!board.published.length) return null;
  return (
    <section className="routine-section" aria-label="Published posts">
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
                    <Link
                      className="person-source-link"
                      href={`/agents/${agentId}?run=${post.runId}`}
                    >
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
  now,
}: {
  entry: AgentRoutine;
  input: WorkbenchInput;
  drafts: WaitingDraft[];
  now: Date;
}) {
  const { routine, state } = entry;
  const on = state.choice !== 'off';
  const delayed = on ? board.delayed.filter((reply) => reply.routine === routine.id) : [];
  return (
    <section className="routine-section" aria-label="Next">
      <h3>Next</h3>
      {on && !canAcceptBackgroundWork(lifecycle) && (
        <p className="muted">
          {agentName} is {lifecycle}, so nothing happens yet.{' '}
          <Link className="person-source-link" href={`/agents/${agentId}?tab=overview`}>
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
            board={board}
            timeZone={agentTimeZone(config)}
            now={now}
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
          {routine.id === X_PUBLISH_ROUTINE
            ? 'Publishes a post'
            : `Answers ${reply.author ?? 'a message'}`}{' '}
          <Moment at={reply.at.toISOString()} as="due" />
        </p>
      ))}
      <WaitingDrafts agentId={agentId} drafts={drafts} />
    </section>
  );
}

function RoutineDetail({
  entry,
  input,
  now,
}: {
  entry: AgentRoutine;
  input: WorkbenchInput;
  now: Date;
}) {
  const { agentId, config, version, xAccount, board } = input;
  const { routine, state } = entry;
  const { connection } = xAccount;
  const enabledTools = new Set(input.enabledTools);
  const values = routineValues({
    agentId,
    version,
    routine,
    state,
    config,
    enabledTools,
  });
  const on = state.choice !== 'off';
  const publishing = routine.id === X_PUBLISH_ROUTINE;
  const week = board.weeks.get(routine.id);
  // What waits is under Next, and published posts have a list of their own.
  const decided = week?.recent.filter(
    ({ outcome }) => outcome !== 'review' && !(publishing && outcome === 'sent'),
  );
  const drafts = routineDrafts(routine, input.drafts, week);
  const heading = `routine-${routine.id}-heading`;
  return (
    <article className="routine-detail" aria-labelledby={heading}>
      <header>
        <h2 id={heading}>{state.title}</h2>
        <p className="muted">{state.description}</p>
        <RoutineMode
          title={state.title}
          choice={state.choice}
          options={modeOptions(routine, input.emailAddress !== undefined)}
          values={values}
        />
        <ProblemNote agentId={agentId} entry={entry} />
      </header>
      {(on || drafts.length > 0) && (
        <NextSection entry={entry} input={input} drafts={drafts} now={now} />
      )}
      <section className="routine-section" aria-label="How it works">
        <h3>How it works</h3>
        <RoutineSettings
          agentId={agentId}
          routine={routine}
          state={state}
          config={config}
          connection={connection}
          values={values}
        />
        {routine.id === followingRoutine && (
          <Link className="person-source-link" href={`/agents/${agentId}?tab=following`}>
            See who it follows
          </Link>
        )}
      </section>
      {week ? (
        <>
          <WeekFlow routineId={routine.id} week={week} />
          {Boolean(decided?.length) && (
            <section className="routine-section" aria-label="What it decided">
              <h3>{publishing ? 'Posts it did not publish' : 'What it decided'}</h3>
              <ul className="decisions" role="list">
                {decided?.map((item) => (
                  <Decision
                    key={item.id}
                    agentId={agentId}
                    item={item}
                    readOnly={state.choice === 'read'}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      ) : (
        on && (
          <section className="routine-section" aria-label="What it decided">
            <h3>What it decided</h3>
            <p className="muted">
              Nothing in the last 7 days. What it reads and why it answers or not shows here.
            </p>
          </section>
        )
      )}
      {publishing && <Published agentId={agentId} board={board} />}
    </article>
  );
}

function TimelineDetail({
  agentId,
  on,
  connected,
}: {
  agentId: string;
  on: boolean;
  connected: boolean;
}) {
  return (
    <article className="routine-detail" aria-labelledby="routine-timeline-heading">
      <header>
        <h2 id="routine-timeline-heading">Read the home timeline</h2>
        <p className="muted">
          It may scroll the account’s own feed, so it knows what people are talking about.
        </p>
      </header>
      <div className="setting-list">
        <SettingSwitch
          action={saveFeedGrant}
          fields={{ agentId, type: 'social.feed' }}
          enabled={on}
          title="Read its home timeline"
          description={on && !connected ? 'Needs an X account.' : 'It looks when it wants to.'}
        />
      </div>
    </article>
  );
}

function IntroductionsDetail({ agentId, on }: { agentId: string; on: boolean }) {
  return (
    <article className="routine-detail" aria-labelledby="routine-introductions-heading">
      <header>
        <h2 id="routine-introductions-heading">Introduce people</h2>
        <p className="muted">
          It connects two people by email when both agreed and it makes sense for them.
        </p>
      </header>
      <div className="setting-list">
        <SettingSwitch
          action={saveChannelGrant}
          fields={{ agentId, type: EMAIL_INTRODUCTION_ACTION }}
          enabled={on}
          title="Introduce people by email"
          description={
            <>
              Once both people agreed. You approve each email.{' '}
              <Link
                className="person-source-link"
                href={`/agents/${agentId}?tab=access&access=consent`}
              >
                Who it may introduce
              </Link>
            </>
          }
        />
      </div>
    </article>
  );
}

/** What the agent does on its own: when, how it went, and every setting of it. */
export function RoutineWorkbench({
  routines,
  renderedAt,
  ...input
}: WorkbenchInput & { routines: AgentRoutine[]; renderedAt: string }) {
  const { agentId, xAccount, board } = input;
  const now = new Date(renderedAt);
  const tools = new Set(input.enabledTools);
  const reading = tools.has('social.feed');
  const introducing = tools.has(EMAIL_INTRODUCTION_ACTION);
  const entries: RoutineEntry[] = routines.map((entry) => ({
    id: entry.routine.id,
    group: entry.routine.id === EMAIL_REPLY_ROUTINE ? 'Email' : 'X',
    title: entry.state.title,
    line: <RoutineLine line={entry.line} />,
    tone: entry.tone,
    content: <RoutineDetail entry={entry} input={input} now={now} />,
  }));
  const timeline: RoutineEntry = {
    id: 'timeline',
    group: 'X',
    title: 'Read the home timeline',
    line: !reading
      ? 'Off'
      : xAccount.connection
        ? 'Before it posts or follows'
        : 'Needs an X account',
    tone: !reading ? 'off' : xAccount.connection ? 'on' : 'problem',
    content: (
      <TimelineDetail agentId={agentId} on={reading} connected={Boolean(xAccount.connection)} />
    ),
  };
  const introductions: RoutineEntry = {
    id: 'introductions',
    group: 'Email',
    title: 'Introduce people',
    line: introducing ? 'You approve each one' : 'Off',
    tone: introducing ? 'on' : 'off',
    content: <IntroductionsDetail agentId={agentId} on={introducing} />,
  };
  return (
    <RoutineBrowser
      entries={[
        ...entries.filter(({ group }) => group === 'X'),
        timeline,
        ...entries.filter(({ group }) => group === 'Email'),
        introductions,
      ]}
    />
  );
}
