import { BrowserSession, useTestBrowserNetwork } from '@/lib/runtime/browser/session';
import { resolveBrowserSite } from '@/lib/runtime/browser/store';

// Preloaded into a real worker by browser-session.test.ts: point its Chromium at the fixture
// sites, and open one agent session as a running job would.
const { TEST_BROWSER_PROXY: proxy, TEST_BROWSER_AGENT: agentId } = process.env;
if (!proxy || !agentId) throw new Error('Missing browser fixture settings.');
await useTestBrowserNetwork({ proxy });
const site = await resolveBrowserSite(agentId, 'example.com');
if (!site?.home) throw new Error('The fixture agent needs the example.com site.');
const session = await BrowserSession.open({
  agentId,
  site,
  purpose: 'task',
  holder: 'test:worker',
  signal: new AbortController().signal,
});
await session.goto(site.home);
