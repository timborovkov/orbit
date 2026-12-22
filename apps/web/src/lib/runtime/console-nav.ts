/** Shared console chrome helpers (pure; safe for unit tests). */

/** The places in the navigation, with every address that belongs to them. */
const places = {
  home: [],
  approvals: ['/approvals'],
  people: ['/people'],
  agents: ['/agents'],
  library: ['/knowledge', '/skills', '/mcp'],
  settings: ['/settings', '/templates', '/evaluations'],
} as const satisfies Record<string, readonly string[]>;

export type ConsolePlace = keyof typeof places;

/** Light poll so worker-created proposals update the badge without a full reload. */
export const PENDING_APPROVAL_COUNT_POLL_MS = 30_000;

const within = (pathname: string, path: string) =>
  pathname === path || pathname.startsWith(`${path}/`);

export function consolePlace(pathname: string): ConsolePlace | undefined {
  if (pathname === '/') return 'home';
  return (Object.keys(places) as ConsolePlace[]).find((place) =>
    places[place].some((path) => within(pathname, path)),
  );
}

/** The agent whose pages are open. */
export function consoleAgentId(pathname: string) {
  const [, section, id] = pathname.split('/');
  return section === 'agents' && id ? id : undefined;
}

/**
 * The agents the navigation names. A long list stays short, and the one that is open is always in
 * it.
 */
export function listedAgents<Agent extends { id: string }>(
  agents: readonly Agent[],
  openId: string | undefined,
  most = 8,
) {
  if (agents.length <= most) return [...agents];
  const first = agents.slice(0, most);
  const open = agents.find(({ id }) => id === openId);
  return !open || first.includes(open) ? first : [...first.slice(0, -1), open];
}

/**
 * Prefer a live fetch over the server-rendered seed. When the layout soft-refreshes
 * and supplies a newer seed, that seed wins until the next live fetch.
 */
export function resolvedPendingApprovalCount(
  serverCount: number,
  liveCount: number | null,
  liveForServerCount: number | null,
): number {
  if (liveCount !== null && liveForServerCount === serverCount) return liveCount;
  return serverCount;
}
