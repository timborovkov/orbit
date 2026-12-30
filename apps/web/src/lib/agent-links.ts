import type { BriefText } from '@/lib/brief-texts';

/**
 * Where everything about an agent lives. Every link to an agent goes through here, from pages,
 * actions and the worker alike, so a page can move without a search for the text of its address.
 */
type Query = Record<string, string | number | null | undefined>;

function link(path: string, query: Query = {}, anchor?: string) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') search.set(name, String(value));
  return `${path}${search.size ? `?${search.toString()}` : ''}${anchor ? `#${anchor}` : ''}`;
}

/** The first page needs no number in its address. */
const later = (number?: number) => (number && number > 1 ? number : null);

const page = (id: string, name: string) => `/agents/${encodeURIComponent(id)}/${name}`;

/** The groups on Abilities, which are also the anchors of its sections. */
export type AbilityGroup = 'x' | 'email' | 'browser' | 'research' | 'people' | 'tools' | 'lookups';

/** The entry of an agent's activity log, as the anchor of its row. */
export const logEntryId = (seq: number) => `log-${seq}`;

export const agentLinks = {
  today: (id: string, anchor?: 'needs-you' | 'reminders') =>
    link(`/agents/${encodeURIComponent(id)}`, {}, anchor),

  activity: (id: string, query?: { before?: number }) => link(page(id, 'activity'), query),
  /** The same log, without what was only for the agent itself. */
  activityConversations: (id: string, query?: { before?: number }) =>
    link(page(id, 'activity/conversations'), query),
  sent: (id: string, number?: number) => link(page(id, 'activity/sent'), { page: later(number) }),
  /** The page of the log that holds this entry, with what came right after it. */
  logEntry: (id: string, seq: number) =>
    link(page(id, 'activity'), { before: seq + 8 }, logEntryId(seq)),
  browser: (id: string) => page(id, 'activity/browser'),
  following: (id: string, number?: number) =>
    link(page(id, 'activity/following'), { page: later(number) }),
  history: (id: string) => page(id, 'activity/history'),
  /** One piece of work from before the agent had an ongoing log. */
  run: (id: string, runId: string) =>
    link(page(id, 'activity/history'), { run: runId }, `run-${runId}`),
  /** The work a request came from, if it is known. */
  origin: (id: string, from: { runId: string | null; logEntry?: number | null }) => {
    if (from.runId) return agentLinks.run(id, from.runId);
    return from.logEntry ? agentLinks.logEntry(id, from.logEntry) : null;
  },

  /** Every conversation is on one page, which opens the one its address names. */
  conversations: (id: string, at: { page?: number } = {}) =>
    link(page(id, 'conversations'), { page: later(at.page) }),
  email: (id: string, at: { thread?: string; message?: string; messagePage?: number } = {}) =>
    link(
      page(id, 'conversations'),
      { messagePage: later(at.messagePage), emailThread: at.thread, emailMessage: at.message },
      at.message && `message-${at.message}`,
    ),
  dms: (id: string, at: { thread?: string | null; intent?: string; messagePage?: number } = {}) =>
    link(
      page(id, 'conversations'),
      { messagePage: later(at.messagePage), dmThread: at.thread, dmIntent: at.intent },
      at.intent && `dm-${at.intent}`,
    ),
  /** A post on X with the replies to it that the administrator posts by hand. */
  xReplies: (id: string, at: { draft?: string } = {}) =>
    link(page(id, 'conversations'), { reply: at.draft }, at.draft && `x-reply-${at.draft}`),

  brief: (id: string, section?: 'knowledge' | 'skills') => link(page(id, 'brief'), {}, section),
  memory: (id: string, memoryPage?: number) =>
    link(page(id, 'memory'), { page: later(memoryPage) }),
  memoryEvidence: (id: string, memory: { id: string; revision: string }) =>
    link(page(id, `memory/${memory.id}/evidence`), { revision: memory.revision }),
  /** What the agent read from one of its own documents. */
  documentPage: (id: string, documentId: string) => page(id, `brief/documents/${documentId}`),
  /** The file itself, as a download. */
  document: (id: string, documentId: string) => page(id, `knowledge/sources/${documentId}`),

  abilities: (id: string, group?: AbilityGroup) => link(page(id, 'abilities'), {}, group),
  /** One ability with its panel open, by its routine or another panel of the page. */
  ability: (id: string, routine: string) => link(page(id, 'abilities'), { routine }),
  /** Where the administrator returns after signing in at X. */
  xConnection: (id: string, xConnection: 'connected' | 'cancelled' | 'failed') =>
    link(page(id, 'abilities'), { xConnection }, 'x'),

  settings: (id: string, section?: 'spending' | 'model' | 'memory') =>
    link(page(id, 'settings'), {}, section),
  versions: (id: string, at: { left?: string; right?: string; page?: number } = {}) =>
    link(
      page(id, 'versions'),
      { left: at.left, right: at.right, page: later(at.page) },
      at.right ? 'compare' : undefined,
    ),

  chat: (
    id: string,
    query?: { run?: string; session?: string; before?: number; rewrite?: BriefText },
  ) => link(page(id, 'chat'), query),
  tryOut: (id: string) => page(id, 'try'),
};
