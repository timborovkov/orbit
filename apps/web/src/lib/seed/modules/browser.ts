import { browserSecretSubject } from '@/lib/runtime/browser/store';
import { encryptSecret } from '@/lib/runtime/secrets';
import { agentBrowserSites, browserAccounts, browserSteps, skills } from '@/lib/schema';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_ACTOR, DEMO_AGENTS, DEMO_BROWSER } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

const siteSkills = [
  {
    name: 'browser-x',
    title: 'Browser notes: X',
    description: 'Navigation notes for agents using X in their own browser.',
    body: [
      '- Home timeline: https://x.com/home. Notifications: https://x.com/notifications.',
      '- A post opens at https://x.com/<handle>/status/<id>; report that URL in findings.',
      '- Search: https://x.com/search?q=<terms>&f=live for latest posts.',
      '- To write a post, open https://x.com/compose/post. Replies open from the reply icon under a post.',
      '- “Something went wrong” usually clears after reopening the page once.',
    ].join('\n'),
  },
  {
    name: 'browser-reddit',
    title: 'Browser notes: Reddit',
    description: 'Navigation notes for agents using Reddit in their own browser.',
    body: [
      '- Home feed: https://www.reddit.com/. A community: https://www.reddit.com/r/<name>/.',
      '- Posts live at /r/<name>/comments/<id>/<slug>/; comments add their own id.',
      '- Read each community’s sidebar rules before proposing a post.',
      '- New posts start at https://www.reddit.com/r/<name>/submit with Title and Body fields.',
    ].join('\n'),
  },
];

export const browserModule: SeedModule = {
  name: 'browser',
  async apply({ tx, now, encryptionKeyConfigured }) {
    for (const skill of siteSkills)
      await tx
        .insert(skills)
        .values({ ...skill, actor: DEMO_ACTOR })
        .onConflictDoNothing({ target: skills.name });

    const site = {
      id: DEMO_BROWSER.scoutSite,
      agentId: DEMO_AGENTS.scout,
      domain: 'news.ycombinator.com',
      homeUrl: 'https://news.ycombinator.com/',
      loginUrl: null,
      writeMode: 'ask' as const,
      writesPerHour: 4,
      updatedAt: now,
    };
    await tx
      .insert(agentBrowserSites)
      .values(site)
      .onConflictDoUpdate({ target: agentBrowserSites.id, set: site });

    if (!encryptionKeyConfigured) return;
    const accounts = [
      {
        id: DEMO_BROWSER.scoutX,
        agentId: DEMO_AGENTS.scout,
        site: 'x' as const,
        username: 'orbit_scout_demo',
        handle: 'orbit_scout_demo',
        automationDisclosed: true,
        status: 'challenge' as const,
        statusDetail: 'X asked for a human check after a new sign-in.',
        checkedAt: demoTime(now, -40 * 60 * 1000),
      },
      {
        id: DEMO_BROWSER.mayaReddit,
        agentId: DEMO_AGENTS.maya,
        site: 'reddit' as const,
        username: 'orbit_maya_demo',
        handle: 'orbit_maya_demo',
        automationDisclosed: false,
        status: 'unknown' as const,
        statusDetail: null,
        checkedAt: null,
      },
    ];
    for (const account of accounts) {
      const values = {
        ...account,
        encryptedPassword: encryptSecret(
          browserSecretSubject.password(account.id),
          'demo-password-not-real',
        ),
        updatedAt: now,
      };
      await tx
        .insert(browserAccounts)
        .values(values)
        .onConflictDoUpdate({ target: browserAccounts.id, set: values });
    }
    const steps = ['start', 'open home', 'type secret', 'finish'];
    for (const [index, action] of steps.entries())
      await tx
        .insert(browserSteps)
        .values({
          agentId: DEMO_AGENTS.scout,
          sessionId: DEMO_BROWSER.session,
          site: 'x',
          purpose: index < 2 ? 'task' : 'login',
          step: index + 1,
          action,
          detail: {},
          url: index ? 'https://x.com/i/flow/login' : 'https://x.com/home',
          createdAt: demoTime(now, (-45 + index) * 60 * 1000),
        })
        .onConflictDoNothing({ target: [browserSteps.sessionId, browserSteps.step] });
  },
};
