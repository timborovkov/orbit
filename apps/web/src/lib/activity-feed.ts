import { logEntryId } from '@/lib/agent-links';
import type {
  SessionLogAction,
  SessionLogCall,
  SessionLogEntry,
  SessionLogEvent,
  SessionLogSource,
} from '@/lib/server/session-queries';

/*
 * An agent's log as a person reads it: what reached the agent and what it did for somebody, each
 * as one line with its outcome. The steps in between are folded into one line of their own.
 */

export type FeedIcon =
  'mail' | 'message' | 'post' | 'person' | 'browser' | 'tool' | 'administrator' | 'orbit' | 'steps';

export interface FeedOutcome {
  label: string;
  tone: 'ok' | 'attention' | 'problem' | 'quiet';
}

export interface FeedDetail {
  label: string;
  text: string;
}

export interface FeedLink {
  label: string;
  href: string;
  external?: boolean;
}

/** One step inside a folded line. */
export interface FeedStep {
  id: string;
  /** The tool it used. Unset for something it heard. */
  tool?: string;
  title: string;
  failed: boolean;
  sources: SessionLogSource[];
  details: FeedDetail[];
}

interface FeedTurn {
  seq: number;
  anchor?: string;
  at: string;
  text: string;
  steps: FeedStep[];
}

export interface FeedItem {
  id: string;
  /** Where a link to its entry of the log lands. */
  anchor?: string;
  at: string;
  icon: FeedIcon;
  title: string;
  text?: string;
  /** Why, in the agent's own words. */
  why?: string;
  /** What Orbit or whoever decided said about it. */
  notes?: string[];
  outcome?: FeedOutcome;
  /** How a post did. */
  measures?: string[];
  links?: FeedLink[];
  details?: FeedDetail[];
  /** Folded work: what it wrote for itself and the steps it took, one part for each turn. */
  turns?: FeedTurn[];
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const plainName = (name: string) => sentence(name.replaceAll(/[._:-]+/g, ' ').trim());
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : undefined);
const recipientName = (recipient: string) => recipient.replace(/^\w+:/, '');

/** What an action is about, whatever became of it. */
export function describeAction(
  { type, recipients, payload }: Pick<SessionLogAction, 'type' | 'recipients' | 'payload'>,
  /** Handles of the accounts whose ids an action names. */
  names: ReadonlyMap<string, string> = new Map(),
): { icon: FeedIcon; title: string; text?: string } {
  const whom = recipients.map((one) => names.get(one) ?? recipientName(one)).join(' and ');
  const to = whom && !/^\d+$/.test(whom) ? ` to ${whom}` : '';
  const draft = text(payload.draft) ?? text(payload.text) ?? text(payload.body);
  const account = text(payload.username);
  switch (type) {
    case 'email.send':
      return { icon: 'mail', title: `Email${to}`, text: draft };
    case 'email.introduction':
      return { icon: 'person', title: `Introduction${to}`, text: draft };
    case 'x.reply':
      return { icon: 'message', title: `Reply${to} on X`, text: draft };
    case 'x_dm.reply':
      return { icon: 'message', title: `Private message${to} on X`, text: draft };
    case 'x.post':
      return { icon: 'post', title: 'Post on X', text: draft };
    case 'x.follow':
    case 'x.unfollow':
      return {
        icon: 'person',
        title: `${type === 'x.follow' ? 'Follow' : 'Unfollow'} ${account ? `@${account}` : 'an account'} on X`,
        text: text(payload.reason),
      };
    case 'browser.submit': {
      const kinds: Record<string, string> = { dm: 'Private message', action: 'Change' };
      const kind = text(payload.kind) ?? 'action';
      const site = text(payload.site);
      const handle = text(payload.handle);
      return {
        icon: 'browser',
        title: `${kinds[kind] ?? sentence(kind)}${handle ? ` · ${handle}` : ''}${site ? ` on ${site === 'x' ? 'X' : sentence(site)}` : ''}, in its browser`,
        text: text(payload.summary) ?? draft,
      };
    }
    default:
      return {
        icon: 'tool',
        title: plainName(type.replace(/^(mcp:|treg\.write\.)/, '')),
        text: draft,
      };
  }
}

export function actionOutcome({
  decision,
  review,
  delivery,
  deliveryReason,
}: Pick<SessionLogAction, 'decision' | 'review' | 'delivery' | 'deliveryReason'>): FeedOutcome {
  if (delivery === 'sent') return { label: 'Sent', tone: 'ok' };
  if (delivery === 'queued' || delivery === 'sending')
    return { label: 'On its way', tone: 'attention' };
  if (delivery === 'failed')
    return /unconfirmed|could not be confirmed/i.test(deliveryReason ?? '')
      ? { label: 'Unconfirmed', tone: 'problem' }
      : { label: 'Not delivered', tone: 'problem' };
  if (delivery) return { label: 'Not sent', tone: 'problem' };
  if (review === 'pending') return { label: 'Waiting for approval', tone: 'attention' };
  if (review === 'rejected') return { label: 'Turned down', tone: 'quiet' };
  if (review === 'approved') return { label: 'Approved', tone: 'ok' };
  if (decision === 'suppressed') return { label: 'Practice, not sent', tone: 'quiet' };
  return decision === 'deny'
    ? { label: 'Not allowed', tone: 'problem' }
    : { label: 'Done', tone: 'ok' };
}

type Phrase = [does: string, one?: string, many?: string];
const phrases: Record<string, Phrase> = {
  update_plan: ['updated its plan'],
  update_notes: ['updated its notes'],
  search_history: ['looked through its log'],
  sleep: ['decided when to look again'],
  finish: ['finished'],
  delegate: ['handed out', 'a task', 'tasks'],
  list_my_actions: ['checked what it sent'],
  withdraw_action: ['took back a request'],
  load_skill: ['read', 'a skill', 'skills'],
  search_knowledge: ['searched its knowledge'],
  search_memory: ['searched its memory'],
  save_memory: ['remembered something'],
  correct_memory: ['corrected its memory'],
  forget_memory: ['forgot something'],
  search_conversations: ['searched its conversations'],
  search_people: ['looked up people'],
  check_introductions: ['checked its introductions'],
  list_schedules: ['checked its reminders'],
  create_schedule: ['set', 'a reminder', 'reminders'],
  update_schedule: ['changed a reminder'],
  delete_schedule: ['removed a reminder'],
  list_email_threads: ['looked through its email'],
  read_email_thread: ['read', 'an email conversation', 'email conversations'],
  web_search: ['searched the web'],
  web_read: ['read', 'a web page', 'web pages'],
  web_crawl: ['started reading a whole site'],
  web_source: ['reread a web page'],
  browser_task: ['used its browser'],
  x_search_posts: ['searched X'],
  x_read_post: ['read', 'a post on X', 'posts on X'],
  x_read_profile: ['looked at', 'a profile on X', 'profiles on X'],
  x_home_feed: ['read its X feed'],
  x_trends: ['checked trends on X'],
  x_my_posts: ['checked its own posts'],
  x_list_following: ['checked whom it follows'],
  x_read_dms: ['read its private messages on X'],
  treg_find: ['looked for a data source'],
  treg_lookup: ['looked something up'],
  treg_result: ['read a lookup result'],
};

function toolName(tool: string) {
  const [, connected] = /^mcp_(.+?)(?:_[\da-f]{6,})?$/.exec(tool) ?? [];
  return connected ? `used ${connected.replaceAll(/_+/g, ' ')}` : `used ${plainName(tool)}`;
}

function toolPhrase(tool: string, times: number) {
  if (!(tool in phrases)) return toolName(tool);
  const [does, one, many] = phrases[tool];
  if (one) return times > 1 ? `${does} ${times} ${many}` : `${does} ${one}`;
  return times > 1 ? `${does} ${times} times` : does;
}

/** The one thing about a step worth reading, such as what it searched for. */
function stepSubject(input: string) {
  try {
    const values = JSON.parse(input) as Record<string, unknown>;
    for (const name of [
      'query',
      'phrase',
      'url',
      'goal',
      'username',
      'name',
      'reason',
      'task',
      'text',
    ])
      if (text(values[name])) return text(values[name]);
  } catch {
    // A cut input is no longer JSON.
  }
  return undefined;
}

function callDetails(call: SessionLogCall): FeedDetail[] {
  return [
    { label: 'Asked for', text: call.input },
    ...(call.result === null ? [] : [{ label: 'Result', text: call.result }]),
  ];
}

const outbound = new Set([
  'x_reply',
  'x_post',
  'x_dm_reply',
  'reply_to_email',
  'x_follow',
  'x_unfollow',
  'browser_submit',
  'treg_write',
]);

function step(call: SessionLogCall): FeedStep {
  const subject = stepSubject(call.input);
  const title = sentence(toolPhrase(call.tool, 1));
  return {
    id: `${call.position}`,
    tool: call.tool,
    title: subject ? `${title}: ${subject}` : title,
    failed: call.failed,
    sources: call.sources,
    details: callDetails(call),
  };
}

function isAct({ tool, action }: SessionLogCall) {
  return outbound.has(tool) || Boolean(action && (action.review || action.delivery));
}

/** Reasons that only repeat the outcome are left out. */
function actionNotes(action: SessionLogAction) {
  const outcome = actionOutcome(action);
  if (outcome.tone === 'ok' || outcome.tone === 'attention') return [];
  return [...new Set([...action.reasons, action.deliveryReason])].filter((note) => note !== null);
}

/** Events from outside that carry a result the agent asked for. */
export const ownResults = ['delegate.finished', 'delegate.failed', 'web.crawl', 'treg.result'];

/** What each kind of event is called. One that is missing here is folded away. */
function eventTitle({ source, type, from, warning }: SessionLogEvent, agentName: string) {
  if (source === 'administrator')
    return type === 'message' ? 'An administrator wrote' : type === 'reminder' ? 'Reminder' : null;
  // Results of its own work, not messages, although their content comes from outside.
  if (ownResults.includes(type)) return null;
  if (source === 'external') {
    const who = from ?? 'Somebody';
    const by: Record<string, string> = {
      'email.received': `${who} wrote an email${warning ? ', sender not verified' : ''}`,
      'x mention': `${who} mentioned ${agentName} on X`,
      'x reply under your post': `${who} replied to a post by ${agentName} on X`,
      'x quote of your post': `${who} quoted a post by ${agentName} on X`,
      'x direct message': `${who} sent a private message on X`,
    };
    return by[type] ?? `${who} wrote`;
  }
  const happened: Record<string, string> = {
    'agent.started': 'It was started',
    'lifecycle.changed': 'It was moved between practice and live',
    'configuration.changed': 'Its brief was changed',
    'permissions.changed': 'What it may do was changed',
    'introduction.recipient': 'The person it introduces others to was changed',
    'introduction.dismissed': 'An introduction was dismissed',
    'introduction.consent': 'An answer to an introduction was recorded',
    reminder: 'Its own reminder',
  };
  return happened[type] ?? null;
}

const foldedEvents: Record<string, string> = {
  wake: 'Woke up as planned',
  'action.approved': 'Heard that a request was approved',
  'action.rejected': 'Heard that a request was turned down',
  'action.sent': 'Heard that something was delivered',
  'action.not_sent': 'Heard that something was not delivered',
  'web.crawl': 'Got the pages of a site',
  'treg.result': 'Got the result of a lookup',
  'delegate.finished': 'Got the report of a side task',
  'delegate.failed': 'Heard that a side task failed',
  'x reply review': 'Heard what became of a reply posted by hand',
};

const eventIcon = ({ source, type }: SessionLogEvent): FeedIcon =>
  source === 'administrator'
    ? 'administrator'
    : source === 'orbit'
      ? 'orbit'
      : type === 'email.received'
        ? 'mail'
        : 'message';

/** Work this long after the last is a new line. */
const pause = 60 * 60_000;

/** Newest first. `links` says where a thing can be opened, for the pages that have one. */
export function activityFeed(
  entries: readonly SessionLogEntry[],
  {
    agentName,
    names,
    eventLinks,
    actionLinks,
  }: {
    agentName: string;
    names?: ReadonlyMap<string, string>;
    eventLinks: (event: SessionLogEvent) => FeedLink[];
    actionLinks: (action: SessionLogAction) => FeedLink[];
  },
): FeedItem[] {
  const items: FeedItem[] = [];
  // An entry can hold several lines, and a link to it lands on one.
  const anchored = new Set<number>();
  const anchor = (seq: number) => {
    if (anchored.has(seq)) return undefined;
    anchored.add(seq);
    return logEntryId(seq);
  };
  const fold = (seq: number, at: string, said: string, steps: FeedStep[]) => {
    const last = items.at(-1);
    const turn = last?.turns?.at(-1);
    if (last?.turns && turn && Date.parse(at) - Date.parse(turn.at) < pause) {
      if (turn.seq === seq) {
        turn.steps.push(...steps);
        turn.text ||= said;
      } else last.turns.push({ seq, at, text: said, steps });
      last.at = at;
    } else
      items.push({
        id: `steps-${seq}-${items.length}`,
        at,
        icon: 'steps',
        title: '',
        turns: [{ seq, at, text: said, steps }],
      });
  };
  for (const entry of entries) {
    if (entry.kind === 'events') {
      for (const event of entry.events) {
        const title = eventTitle(event, agentName);
        if (title)
          items.push({
            id: event.id,
            anchor: anchor(entry.seq),
            at: event.at,
            icon: eventIcon(event),
            title,
            text: event.subject ? `${event.subject}\n\n${event.body}` : event.body,
            notes: event.warning ? [event.warning] : undefined,
            links: eventLinks(event),
          });
        else
          fold(entry.seq, event.at, '', [
            {
              id: event.id,
              title:
                foldedEvents[event.type] ?? `Heard about ${plainName(event.type).toLowerCase()}`,
              failed: false,
              sources: [],
              details: [{ label: 'What it was told', text: event.body }],
            },
          ]);
      }
      continue;
    }
    const acts = entry.calls.filter(isAct);
    const steps = entry.calls.filter((call) => !isAct(call));
    if (steps.length || entry.text) fold(entry.seq, entry.at, entry.text, steps.map(step));
    for (const call of acts) {
      const { action } = call;
      const input = stepInput(call.input);
      items.push({
        id: `${entry.seq}-${call.position}`,
        anchor: anchor(entry.seq),
        at: entry.at,
        ...describeAction(
          action ?? { type: actionType(call.tool), recipients: [], payload: input },
          names,
        ),
        why: text(input.reason),
        outcome: action
          ? actionOutcome(action)
          : call.status === 'done'
            ? { label: 'Not sent', tone: 'problem' }
            : { label: 'Working on it', tone: 'attention' },
        notes: action ? actionNotes(action) : refusal(call),
        links: action ? actionLinks(action) : [],
        details: callDetails(call),
      });
    }
  }
  return items
    .map((item) => (item.turns ? { ...item, ...foldedWork(item.turns, anchor) } : item))
    .reverse();
}

function stepInput(input: string) {
  try {
    return JSON.parse(input) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const actionType = (tool: string) =>
  ({
    reply_to_email: 'email.send',
    x_reply: 'x.reply',
    x_dm_reply: 'x_dm.reply',
    x_post: 'x.post',
    x_follow: 'x.follow',
    x_unfollow: 'x.unfollow',
    browser_submit: 'browser.submit',
  })[tool] ?? tool;

/** Why nothing was proposed, as the tool told the agent. */
function refusal(call: SessionLogCall) {
  const error = call.failed && call.result ? text(stepInput(call.result).error) : undefined;
  return error ? [error] : [];
}

function foldedWork(turns: FeedTurn[], anchor: (seq: number) => string | undefined) {
  const steps = turns.flatMap((turn) => turn.steps);
  const used = Map.groupBy(
    steps.flatMap(({ tool }) => tool ?? []),
    (tool) => tool,
  );
  const said = [...used].map(([tool, times]) => toolPhrase(tool, times.length));
  const shown = said.slice(0, 3);
  const more = said.length - shown.length;
  return {
    title: said.length
      ? sentence(shown.join(', ') + (more ? ` and ${more} more` : ''))
      : (steps.at(0)?.title ?? 'Thought it over'),
    text: turns.findLast((turn) => turn.text)?.text,
    // What it did for somebody was named first, so a link prefers that.
    turns: turns.map((turn) => ({ ...turn, anchor: anchor(turn.seq) })),
  };
}
