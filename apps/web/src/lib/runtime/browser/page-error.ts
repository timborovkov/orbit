/** Chromium's code for a load that failed below HTTP, such as net::ERR_CONNECTION_RESET. */
const netError = /net::(ERR_[A-Z0-9_]+)/;

type PageLoadFailure = {
  message: string;
  /** The site answered and said no, so trying again will not help. */
  refused: boolean;
};

/**
 * Why a page did not load, for the agent and the administrator. `status` is the last answer to
 * the page's own request, if there was one. `error` is absent when Chromium showed that answer
 * as a blank page instead of failing. Undefined when the error is not about loading.
 */
export function pageLoadFailure(
  name: string,
  status: number | undefined,
  error?: Error,
): PageLoadFailure | undefined {
  const code = error && netError.exec(error.message)?.[1];
  if (error && !code && error.name !== 'TimeoutError') return undefined;
  if (status === 401 || status === 403 || status === 451)
    return {
      message: `${name} refused to open the page in the agent’s browser (HTTP ${status}). The site may block automated browsers, so trying again is unlikely to help.`,
      refused: true,
    };
  if (status === 429)
    return {
      message: `${name} is limiting requests from the agent’s browser (HTTP 429). Try again later.`,
      refused: false,
    };
  if (status && status >= 500)
    return {
      message: `${name} had a server error (HTTP ${status}). Try again later.`,
      refused: false,
    };
  if (status && status >= 400)
    return { message: `${name} did not open the page (HTTP ${status}).`, refused: false };
  if (!error) return undefined;
  if (!code) return { message: `${name} did not load in time. Try again later.`, refused: false };
  // Orbit's own guard, not the site: a private address or a page outside the agent's sites.
  if (code === 'ERR_BLOCKED_BY_CLIENT')
    return { message: `Orbit’s own safety checks blocked this ${name} page.`, refused: false };
  return { message: `${name} could not be reached (${code}). Try again later.`, refused: false };
}
