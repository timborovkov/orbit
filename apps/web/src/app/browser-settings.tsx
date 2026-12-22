import Link from 'next/link';

import {
  removeBrowserSiteAction,
  saveBrowserSiteAction,
  setBrowserOpenWebAction,
} from '@/actions/browser';
import { saveActionMode, saveBrowserTaskGrant } from '@/actions/policy';
import { AbilityPlace } from '@/app/ability-place';
import { type AbilityChoice, AbilityRow } from '@/app/ability-row';
import { BrowserLogin, LoginState } from '@/app/browser-login';
import { loginProblem } from '@/app/browser-login-problem';
import { MoreOptions } from '@/app/more-options';
import { NumberField } from '@/app/routine-fields';
import { SaveButton } from '@/app/save-button';
import { EditRow } from '@/components/edit-row';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import type { FormValues } from '@/lib/form-values';
import type { getBrowserWorkspace } from '@/lib/server/browser-queries';
import { toolPrice } from '@/lib/tool-prices';

const addedAutomationHelp =
  'Say in the account’s profile that it is an automated account run for its owner, and follow the site’s rules on bots.';

const writeModes = [
  { value: 'read', label: 'Only read' },
  { value: 'ask', label: 'Ask me first' },
  { value: 'full', label: 'By itself' },
];

type Browser = Awaited<ReturnType<typeof getBrowserWorkspace>>;
type Site = Browser['addedSites'][number];

/** What the agent's own browser may do, and where. */
export function BrowserPlace({
  agentId,
  browser,
  asksFirst,
  workspaceAsksFirst,
}: {
  agentId: string;
  browser: Browser;
  asksFirst: string[];
  workspaceAsksFirst: string[];
}) {
  const { sites, addedSites, openWeb, waiting, browsingEnabled, actingEnabled } = browser;
  const unused =
    !browsingEnabled &&
    !openWeb &&
    !actingEnabled &&
    !addedSites.length &&
    !sites.some(({ account }) => account);
  const mode = actingEnabled ? (asksFirst.includes('browser.submit') ? 'ask' : 'auto') : 'off';
  const onOff = (enabled: boolean, action: AbilityChoice['action']): AbilityChoice => ({
    value: String(enabled),
    options: [
      { value: 'false', label: 'Off' },
      { value: 'true', label: 'On' },
    ],
    name: 'enabled',
    values: [['agentId', agentId]],
    action,
  });
  return (
    <AbilityPlace
      id="browser"
      title="Browser"
      unused={unused ? 'Work on websites with a browser of its own' : undefined}
      panels={addedSites.map(({ domain }) => domain)}
      status={
        waiting.length > 0 && (
          <span data-problem>
            {waiting.join(' and ')} {waiting.length > 1 ? 'need' : 'needs'} a human check
          </span>
        )
      }
      action={
        <Link className="person-source-link" href={agentLinks.browser(agentId)}>
          {waiting.length ? 'Take over in Live view' : 'Watch it work in Activity'}
        </Link>
      }
    >
      <AbilityRow
        id="browser.task"
        title="Use a browser"
        price={toolPrice('browser.task')}
        choice={onOff(browsingEnabled, saveBrowserTaskGrant)}
      />
      <AbilityRow
        id="browser.open"
        title="Read any public page"
        price={toolPrice('browser.task')}
        choice={onOff(openWeb, setBrowserOpenWebAction)}
      />
      <AbilityRow
        id="browser.submit"
        title="Post on X and Reddit"
        price={toolPrice('browser.submit')}
        line={
          mode === 'auto' && workspaceAsksFirst.includes('browser.submit')
            ? 'Asks first, as this workspace requires'
            : undefined
        }
        choice={{
          value: mode,
          options: [
            { value: 'off', label: 'Off' },
            { value: 'ask', label: 'Ask me first' },
            {
              value: 'auto',
              label: 'By itself',
              confirm: 'It publishes from its own browser without asking once the agent is live.',
            },
          ],
          name: 'choice',
          values: [
            ['agentId', agentId],
            ['type', 'browser.submit'],
            ['was', mode],
          ],
          action: saveActionMode,
        }}
      />
      {addedSites.map((site) => (
        <SiteRow key={site.domain} agentId={agentId} site={site} />
      ))}
      {sites.map(({ site, label, automationLabelHelp, account }) => (
        <BrowserLogin
          key={site}
          agentId={agentId}
          site={site}
          label={label}
          title={`Log-in for ${label}`}
          automationLabelHelp={automationLabelHelp}
          account={account}
        />
      ))}
      <EditRow
        label="Add a site"
        value="Any public site it should work on"
        unset
        action={saveBrowserSiteAction}
        saveLabel="Add site"
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="add" value="on" />
        <Field>
          <FieldLabel htmlFor="site-domain">Site</FieldLabel>
          <Input
            id="site-domain"
            name="domain"
            autoComplete="off"
            required
            maxLength={2048}
            placeholder="forum.example.com"
            aria-describedby="site-domain-help"
          />
          <FieldDescription id="site-domain-help">Its subdomains are included.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="site-mode">What the agent may change there</FieldLabel>
          <ChoiceSelect
            id="site-mode"
            name="writeMode"
            defaultValue="read"
            options={[
              { value: 'read', label: 'Nothing, it only reads' },
              { value: 'ask', label: 'What you approve, one change at a time' },
              { value: 'full', label: 'Anything, by itself' },
            ]}
          />
        </Field>
        <MoreOptions>
          <WritesField />
          <PageFields />
        </MoreOptions>
      </EditRow>
    </AbilityPlace>
  );
}

function WritesField({ value = 10 }: { value?: number }) {
  return (
    <NumberField
      name="writesPerHour"
      label="Changes an hour, at most"
      value={String(value)}
      min={1}
      max={120}
    />
  );
}

function PageFields({ homeUrl, loginUrl }: { homeUrl?: string; loginUrl?: string | null }) {
  return (
    <>
      {(
        [
          ['homeUrl', 'Start page', homeUrl],
          ['loginUrl', 'Log-in page', loginUrl ?? undefined],
        ] as const
      ).map(([name, label, saved]) => (
        <Field key={name}>
          <FieldLabel htmlFor={`site-${name}`}>{label} (optional)</FieldLabel>
          <Input
            id={`site-${name}`}
            name={name}
            type="url"
            autoComplete="off"
            maxLength={2048}
            defaultValue={saved}
            placeholder="https://…"
          />
        </Field>
      ))}
    </>
  );
}

function SiteRow({ agentId, site }: { agentId: string; site: Site }) {
  const { domain, account, writeMode, writesPerHour, homeUrl, loginUrl } = site;
  const values: FormValues = [
    ['agentId', agentId],
    ['domain', domain],
  ];
  return (
    <AbilityRow
      id={domain}
      title={domain}
      line={
        account ? (
          <LoginState account={account} />
        ) : writeMode === 'read' ? undefined : (
          `Up to ${writesPerHour} changes an hour`
        )
      }
      problem={loginProblem(account)}
      choice={{
        value: writeMode,
        options: writeModes.map((mode) =>
          mode.value === 'full'
            ? {
                ...mode,
                confirm: `It fills in forms, posts and clicks on ${domain} on its own while it is live, within the hourly limit.`,
              }
            : mode,
        ),
        name: 'writeMode',
        values,
        action: saveBrowserSiteAction,
      }}
    >
      <div className="group-surface">
        <BrowserLogin
          agentId={agentId}
          site={domain}
          label={domain}
          title="Log-in"
          automationLabelHelp={addedAutomationHelp}
          account={account}
        />
        <EditRow
          label="Changes an hour"
          value={`At most ${writesPerHour}`}
          description="Approved or not. It does not matter while the agent only reads."
          values={values}
          action={saveBrowserSiteAction}
        >
          <WritesField value={writesPerHour} />
        </EditRow>
      </div>
      <MoreOptions>
        <div className="group-surface">
          <EditRow
            label="Start and log-in page"
            value={loginUrl ? `${homeUrl} · ${loginUrl}` : homeUrl}
            values={values}
            action={saveBrowserSiteAction}
          >
            <PageFields homeUrl={homeUrl} loginUrl={loginUrl} />
          </EditRow>
        </div>
        <SaveButton
          action={removeBrowserSiteAction}
          label="Remove site"
          confirm={`This also removes its log-in and signs the agent’s browser out of ${domain}.`}
          values={values}
        />
      </MoreOptions>
    </AbilityRow>
  );
}
