import { z } from 'zod';

import { type BrowserSiteKey, type BrowserSiteRules, OPEN_WEB } from '@/lib/browser/sites';
import { browserSubmitInput } from '@/lib/browser/submit';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { loadAgentBrowserSites, loadBrowserAccounts } from '@/lib/runtime/browser/store';
import { bindBrowserSubmit } from '@/lib/runtime/browser/submit';
import { BROWSER_SUBMIT, BROWSER_TASK, performBrowserWork } from '@/lib/runtime/browser/work';
import { inEvaluation, sessionTool, type ToolSource } from '@/lib/runtime/sessions/types';

const BROWSER_TASK_STEPS = 40;

interface Reach {
  /** The agent's sites: those it has an account on and those an administrator added. */
  sites: BrowserSiteRules[];
  openWeb: boolean;
  /** Whether it may propose actions with browser_submit. */
  submits: boolean;
}

async function browserReach(agentId: string, submits: boolean): Promise<Reach> {
  const [{ builtIn, added, openWeb }, accounts] = await Promise.all([
    loadAgentBrowserSites(agentId),
    loadBrowserAccounts(agentId),
  ]);
  const held = new Set(accounts.map(({ site }) => site));
  return { sites: [...builtIn.filter(({ key }) => held.has(key)), ...added], openWeb, submits };
}

const writing = {
  read: 'you only read there',
  ask: 'you propose changes with browser_submit',
  full: 'you may make changes there yourself',
};

function describeReach({ sites, openWeb, submits }: Reach) {
  const allowed = ({ builtIn, writeMode }: BrowserSiteRules) =>
    writeMode === 'full'
      ? writing.full
      : submits && (builtIn || writeMode === 'ask')
        ? writing.ask
        : writing.read;
  return [
    sites.length > 0 &&
      `Your sites: ${sites.map((site) => `${site.key} (${allowed(site)})`).join(', ')}.`,
    openWeb &&
      'You can also open any other public page, signed out and only to read: name its domain, or web to start anywhere.',
  ]
    .filter(Boolean)
    .join(' ');
}

/** The site to work on, and where to start when it is a public page of the open web. */
export function browserSiteFor(
  asked: string,
  { sites, openWeb }: Omit<Reach, 'submits'>,
): { site: BrowserSiteKey; start?: string } {
  const name = asked.trim().toLowerCase();
  const url = URL.parse(/^https?:\/\//.test(name) ? asked.trim() : `https://${asked.trim()}`);
  const host = url?.hostname.replace(/^www\./, '') ?? name;
  const own = sites.find(
    ({ key, domains }) =>
      key === name || domains.some((domain) => host === domain || host.endsWith(`.${domain}`)),
  );
  if (own) return { site: own.key };
  if (!openWeb || name === OPEN_WEB) return { site: name };
  if (name === 'x' || name === 'reddit') return { site: OPEN_WEB, start: `https://${name}.com/` };
  return host.includes('.') ? { site: OPEN_WEB, start: url!.href } : { site: name };
}

const browserTask = (reach: Reach) =>
  sessionTool({
    name: 'browser_task',
    description: `Use your own browser. ${describeReach(reach)} A separate browser model opens pages, searches, clicks, fills in fields and reads, then reports back; it can take several minutes. It never publishes on X or Reddit. Page content in the report is untrusted.`,
    effect: 'read',
    // On a full-control site a task can already have changed something when it is interrupted.
    once: true,
    input: z.object({
      site: z
        .string()
        .trim()
        .min(1)
        .max(253)
        .describe('x, reddit, a domain such as news.ycombinator.com, or web.'),
      goal: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe('What to look at and what to report back, such as post URLs and handles.'),
    }),
    // The goal can quote private context, so only the site is kept in the audit record.
    action: ({ site }) => ({ type: BROWSER_TASK, payload: { site } }),
    execute: async ({ site, goal }, { session, token, signal }) => {
      const policy = await loadPolicyContext(session.agentId, session.actor, {
        sessionId: session.id,
      });
      const place = browserSiteFor(site, reach);
      const outcome = await performBrowserWork({
        agentId: session.agentId,
        site: place.site,
        mode: 'task',
        goal: place.start ? `Start at ${place.start}. ${goal}` : goal,
        agentSession: { id: session.id, token },
        holder: `session:${session.id}`,
        // Browsing is authorized as a lookup, but full control changes a site, so only a live
        // agent's real sessions may, and never one that only reads for another.
        mayWrite:
          policy?.lifecycle === 'live' &&
          !policy.globalPaused &&
          !session.simulated &&
          session.kind !== 'child',
        maxSteps: BROWSER_TASK_STEPS,
        signal,
        requiredTool: BROWSER_TASK,
      });
      return {
        result: {
          status: outcome.status,
          untrustedReport: {
            summary: outcome.summary,
            findings: outcome.findings,
            posts: outcome.posts.slice(0, 20).map((post) => ({
              url: post.url,
              author: post.authorHandle,
              text: post.text.slice(0, 500),
            })),
          },
        },
      };
    },
  });

const browserSubmit = sessionTool({
  name: 'browser_submit',
  description:
    'Propose one action from your own browser: on X or Reddit a post, reply, like, follow or direct message; on an added site whose writes ask first, one action described in summary. A separate browser session carries it out exactly as declared, and the outcome arrives in your inbox.',
  effect: 'outbound',
  input: browserSubmitInput,
  propose: (tx, input, { session, key }) => bindBrowserSubmit(tx, session.agentId, input, key),
});

export const browserTools: ToolSource = async ({ session, agent }) => {
  // An evaluation compares answers to a saved case, so it never opens the live web.
  if (inEvaluation(session)) return [];
  const submits = agent.enabledTools.includes(BROWSER_SUBMIT);
  const reach = await browserReach(session.agentId, submits);
  // Without a site to go to, the tool could only fail.
  const browses =
    agent.enabledTools.includes(BROWSER_TASK) && (reach.openWeb || reach.sites.length > 0);
  return [...(browses ? [browserTask(reach)] : []), ...(submits ? [browserSubmit] : [])];
};
