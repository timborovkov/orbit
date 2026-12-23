import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { DEMO_AGENTS, DEMO_CONFIGS, DEMO_RUNS, DEMO_SOURCE_EVENTS } from '@/lib/seed/ids';

import { agentLinks } from '../apps/web/src/lib/agent-links';
import { openAgentPlace } from './workspace-nav';

const databaseUrl = 'postgres://orbit:orbit_dev@localhost:5432/orbit_test';

function seedDemo() {
  execFileSync('bun', ['run', 'db:seed:demo', '--reset'], {
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl },
  });
}

async function signIn(page: Page) {
  await page.goto('/people/introductions');
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}

/** Writes down in the panel of one participant that they agreed. */
async function recordAnswer(page: Page, name: string, evidence: string) {
  await page
    .getByRole('region', { name, exact: true })
    .getByRole('button', { name: 'Record decision' })
    .click();
  const panel = page.getByRole('dialog', { name: `What ${name} answered` });
  await panel.getByLabel('How do you know?').fill(evidence);
  await panel.getByRole('combobox', { name: 'Decision' }).click();
  await page.getByRole('option', { name: 'Agreed', exact: true }).click();
  await panel.getByRole('button', { name: 'Record decision' }).click();
  await expect(panel).toBeHidden();
}

test('Scout setup, private opt-in and People linking continue the same proposal', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  seedDemo();
  const scout = DEMO_AGENTS.scout;
  const email = `tim-${randomUUID()}@example.test`;
  const founderEmail = `ada-${randomUUID()}@example.test`;
  const rationale =
    'Ada is building an agent platform in Helsinki and Tim connects Nordic builders.';
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);

  await page.goto('/people');
  await page.getByRole('button', { name: 'Add person' }).click();
  const newPerson = page.getByRole('dialog', { name: 'Add a person' });
  await newPerson.getByLabel(/^Name/).fill('Tim Browser Fixture');
  await newPerson.getByLabel(/^Email address/).fill(email);
  await newPerson.getByLabel('This address belongs to this person.').check();
  await newPerson.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText(email, { exact: true })).toBeVisible();

  await page.goto(agentLinks.abilities(scout, 'people'));
  // Introductions were never used here, so the place is one line until it is wanted.
  const setUp = page.getByRole('button', { name: 'Set up People' });
  await setUp.click();
  const recipientRow = page.getByRole('button', { name: /^Who it introduces people to/ });
  await expect(recipientRow).toContainText('Nobody chosen');
  await recipientRow.click();
  const settings = page.getByRole('dialog', { name: 'Who it introduces people to' });
  await settings.getByRole('combobox', { name: 'Person and confirmed email' }).click();
  await page.getByRole('option', { name: `Tim Browser Fixture · ${email}` }).click();
  await settings.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(settings).toBeHidden();
  await expect(recipientRow).toContainText(`Tim Browser Fixture · ${email}`);
  await expect(page.getByRole('switch', { name: 'Suggest introductions' })).not.toBeChecked();

  const store = postgres(databaseUrl);
  const proposalId = randomUUID();
  try {
    // The PostgreSQL acceptance test generates the same proposal through the worker with stubbed inference.
    await store.begin(async (tx) => {
      const [founder] = await tx`
        select event.id, event.text, identity.person_id, identity.revision, identity.id as identity_id
        from source_events event join person_identities identity on identity.id = event.person_identity_id
        where event.agent_id = ${scout} and event.provider_event_id = '9000063'`;
      const [recipient] = await tx`
        select assignment.id, assignment.person_id, identity.id as identity_id, identity.revision
        from agent_introduction_recipients assignment join person_identities identity on identity.id = assignment.identity_id
        where assignment.agent_id = ${scout}`;
      const [run] = await tx`
        insert into simulation_runs (agent_id, configuration_id, origin, channel, status, input, actor, expires_at, result)
        values (${scout}, ${DEMO_CONFIGS.scoutV1}, 'discovery', 'x', 'completed', ${founder.text},
          'orbit-demo-seed', now(), ${tx.json({ steps: [], actions: [], error: null })})
        returning id`;
      await tx`update source_events set run_id = ${run.id} where id = ${founder.id}`;
      await tx`insert into action_intents (id, agent_id, run_id, action_type, decision, idempotency_key)
        values (${proposalId}, ${scout}, ${run.id}, 'people.introduce', 'allow', ${`orbit-demo:${proposalId}`})`;
      const first = {
        name: 'Ada Founder',
        blurb: 'Builds an evaluation platform.',
        sourceKind: 'event',
        sourceId: founder.id,
        identityId: founder.identity_id,
        identityRevision: founder.revision,
      };
      const second = {
        name: 'Tim Browser Fixture',
        blurb: 'Connects Nordic agent builders.',
        sourceKind: 'assignment',
        sourceId: recipient.id,
        identityId: recipient.identity_id,
        identityRevision: recipient.revision,
      };
      await tx`insert into introduction_proposals
          (id, agent_id, run_id, first_person_id, second_person_id, first_disclosure, second_disclosure, rationale, disclosure_version)
        values (${proposalId}, ${scout}, ${run.id}, ${founder.person_id}, ${recipient.person_id},
          ${tx.json(first)}, ${tx.json(second)}, ${rationale}, 2)`;
    });

    await page.setViewportSize({ width: 390, height: 844 });
    const proposalUrl = `/people/introductions/${proposalId}`;
    await page.goto(proposalUrl);
    await expect(page.getByText('Awaiting founder email', { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Original X post' })).toContainText(
      'platform in Helsinki',
    );
    await expect(page.getByRole('link', { name: 'View original X post' })).toHaveAttribute(
      'href',
      'https://x.com/i/web/status/9000063',
    );
    await expect(page.getByRole('link', { name: 'View original X post' })).toHaveAttribute(
      'target',
      '_blank',
    );
    await expect(page.getByText(rationale)).toBeVisible();
    const ada = page.getByRole('region', { name: 'Ada Founder' });
    await ada.getByRole('button', { name: 'Record decision' }).click();
    await page.getByRole('combobox', { name: 'Decision' }).click();
    await expect(page.getByRole('option', { name: 'Declined', exact: true })).toBeVisible();
    await expect(page.getByRole('option', { name: 'Agreed', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Copy private opt-in message' }).click();
    await expect(page.getByText('Copied', { exact: true })).toBeVisible();
    const message = await page.evaluate(() => navigator.clipboard.readText());
    expect(message).toContain('open to an email introduction to Tim Browser Fixture');
    expect(message).toContain('scout-intro@inbound.example.test');
    expect(message).not.toContain(email);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);

    await page.getByRole('button', { name: 'Add their email' }).click();
    const founderPanel = page.getByRole('dialog');
    await founderPanel.getByLabel(/^Email address/).fill(founderEmail);
    await founderPanel
      .getByLabel('How do you know?')
      .fill('Ada replied privately and sent email from this address.');
    await founderPanel.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(founderPanel.getByRole('alert')).toContainText('matching inbound email');
    const [thread] =
      await store`insert into email_threads (agent_id) values (${scout}) returning id`;
    await store`insert into email_messages (agent_id, resend_email_id, event, sender, subject, received_at, thread_id)
      values (${scout}, ${randomUUID()}, '{}', ${`Ada Founder <${founderEmail}>`}, 'Synthetic opt-in reply', now(), ${thread.id})`;
    await founderPanel.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(founderPanel).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`${proposalUrl}$`));
    await expect(page.getByText(`To ${founderEmail}, ${email}`)).toBeVisible();
    await expect(page.getByText('Waiting for consent', { exact: true })).toBeVisible();
    expect(await store`select id from simulation_runs where agent_id = ${scout}`).toHaveLength(1);

    for (const name of ['Ada Founder', 'Tim Browser Fixture']) {
      const party = page.getByRole('region', { name });
      await recordAnswer(page, name, 'Agreed to this exact email and both addresses.');
      await expect(party.getByRole('button', { name: 'Record revocation' })).toBeVisible();
      await expect(party.getByText('Agreed', { exact: true })).toBeVisible();
    }
    await expect(page.getByText('Ready for review', { exact: true })).toBeVisible();
    const accessUrl = agentLinks.abilities(scout, 'people');
    await page.goto(accessUrl);
    await recipientRow.click();
    const recipientLink = settings.getByRole('link', { name: 'Tim Browser Fixture' });
    const recipientPath = await recipientLink.getAttribute('href');
    expect(recipientPath).toMatch(/^\/people\/[a-f0-9-]{36}#person-identities$/);
    await page.goto(recipientPath!);
    await page.getByRole('button', { name: `Actions for ${email}` }).click();
    await page.getByRole('menuitem', { name: 'Withdraw confirmation' }).click();
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(page.getByText('You confirmed this address', { exact: true })).toHaveCount(0);
    await page.goto(accessUrl);
    await expect(recipientRow).toContainText('Their email confirmation changed');
    await recipientRow.click();
    await expect(settings.getByText(/selected email confirmation changed/)).toBeVisible();

    await expect(recipientLink).toHaveAttribute('href', recipientPath!);
    await page.goto(recipientPath!);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const newAddress = page.getByRole('dialog', { name: 'Add a way to reach them' });
    const replacement = `tim-replacement-${randomUUID()}@example.test`;
    await newAddress.getByLabel(/^Email address/).fill(replacement);
    await newAddress.getByLabel('This address belongs to this person.').check();
    await newAddress.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('You confirmed this address', { exact: true })).toBeVisible();
    await page.goto(accessUrl);
    await recipientRow.click();
    await settings.getByRole('combobox', { name: 'Person and confirmed email' }).click();
    await page.getByRole('option', { name: `Tim Browser Fixture · ${replacement}` }).click();
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(recipientRow).toContainText(replacement);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await recipientRow.click();
    await settings.getByRole('button', { name: 'Remove recipient' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remove recipient' }).click();
    await expect
      .poll(async () => {
        await page.goto(accessUrl);
        return (await setUp.or(recipientRow).first().textContent()) ?? '';
      })
      .toMatch(/Set up People|Nobody chosen/);
    await page.goto(proposalUrl);
    await expect(page.getByText(/introduction recipient was removed or changed/)).toBeVisible();
    await page.getByRole('link', { name: 'View in Approvals' }).click();
    await expect(page.getByText(/introduction recipient was removed or changed/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();

    await page.goto(proposalUrl);
    const dismiss = page.getByRole('button', { name: 'Dismiss proposal', exact: true });
    await dismiss.click();
    const dialog = page.getByRole('alertdialog', { name: 'Dismiss this proposal?' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dismiss).toBeFocused();
    await dismiss.click();
    await dialog.getByRole('button', { name: 'Dismiss proposal', exact: true }).click();
    await expect(page.getByText('Dismissed', { exact: true })).toBeVisible();
    await expect(page.getByText(/Dismissed by admin@example.com/)).toBeVisible();
    await expect(ada.getByText('Agreed', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Record revocation' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Introductions', exact: true }).click();
    await expect(
      page.getByRole('link', { name: /Ada Founder and Tim Browser Fixture.*Dismissed/ }),
    ).toBeVisible();
  } finally {
    await store.end();
  }
});

test('Maya’s introduction waits for both people and revocation blocks an approved draft', async ({
  page,
}) => {
  test.setTimeout(60_000);
  seedDemo();
  const store = postgres(databaseUrl);
  let originalPostHref: string;
  try {
    const [post] = await store.begin(async (tx) => {
      await tx`
        update simulation_runs set origin = 'discovery', channel = 'x'
        where id = ${DEMO_RUNS.mayaSucceeded}
      `;
      return tx<{ provider_event_id: string }[]>`
        update source_events set run_id = ${DEMO_RUNS.mayaSucceeded}
        where id = ${DEMO_SOURCE_EVENTS.mayaAlex}
        returning provider_event_id
      `;
    });
    originalPostHref = `https://x.com/i/web/status/${post.provider_event_id}`;
  } finally {
    await store.end();
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);

  await page.goto('/people');
  await page.getByRole('link', { name: 'Introductions', exact: true }).click();
  await page.getByRole('link', { name: /Alex Chen and Priya Patel/ }).click();
  await expect(page.getByRole('heading', { name: 'Alex Chen and Priya Patel' })).toBeVisible();
  await expect(page.getByText('Waiting for consent', { exact: true })).toBeVisible();

  const alex = page.getByRole('region', { name: 'Alex Chen' });
  const priya = page.getByRole('region', { name: 'Priya Patel' });
  await expect(alex.getByText('Would share with Priya Patel')).toBeVisible();
  await expect(priya.getByText('Would share with Alex Chen')).toBeVisible();
  await recordAnswer(page, 'Alex Chen', 'Alex agreed to the displayed disclosure.');
  await expect(alex.getByRole('button', { name: 'Record revocation' })).toBeVisible();
  await expect(alex.getByText('Agreed', { exact: true })).toBeVisible();
  await expect(priya.getByText('Awaiting decision', { exact: true })).toBeVisible();
  await expect(page.getByText('Waiting for consent', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Introduction draft' })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await recordAnswer(page, 'Priya Patel', 'Priya agreed to the displayed disclosure.');
  await expect(page.getByText('Ready for review', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Introduction draft' })).toContainText(
    'Hello Alex Chen and Priya Patel',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(
    (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
      .violations,
  ).toEqual([]);

  await page.getByRole('link', { name: 'View in Approvals' }).click();
  const draft = page.getByRole('article').filter({ hasText: 'Hello Alex Chen and Priya Patel' });
  await expect(
    draft.getByRole('heading', { name: 'Maya wants to introduce Alex Chen and Priya Patel' }),
  ).toBeVisible();
  const originalPost = { name: /^Their post on X/ };
  await expect(draft.getByRole('link', originalPost)).toHaveAttribute('href', originalPostHref);
  await expect(draft.getByRole('link', originalPost)).toHaveAttribute('target', '_blank');
  await expect(draft.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await draft.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(draft).toHaveCount(0);
  await page.getByRole('radio', { name: 'Decided' }).click();
  const decided = page
    .getByRole('list', { name: 'Decisions' })
    .getByRole('listitem')
    .filter({ hasText: 'Maya wanted to introduce Alex Chen and Priya Patel' });
  await expect(decided.getByText('Approved', { exact: true })).toBeVisible();
  await decided.locator('summary').first().click();
  await decided.getByRole('link', { name: 'What each person agreed to' }).click();
  await expect(page.getByText('Approved draft', { exact: true })).toBeVisible();

  await alex.getByRole('button', { name: 'Record revocation' }).click();
  const revocation = page.getByRole('dialog', { name: 'Alex Chen changed their mind' });
  await revocation.getByLabel('How do you know?').fill('Alex withdrew permission after approval.');
  await revocation.getByRole('button', { name: 'Record revocation' }).click();
  await expect(revocation).toBeHidden();
  await expect(page.getByText('Blocked', { exact: true })).toBeVisible();
  await expect(alex.getByText('Revoked', { exact: true })).toBeVisible();
  await expect(priya.getByText('Agreed', { exact: true })).toBeVisible();
  await expect(page.getByText('You approved this draft.')).toBeVisible();

  const rationale = page.getByRole('region', { name: 'Why this match' });
  await expect(rationale).toContainText('Suggested by Maya');
  await rationale.getByRole('link', { name: 'See how it got there', exact: true }).click();
  await openAgentPlace(page, 'people');
  const grant = page.getByRole('switch', { name: 'Suggest introductions' });
  await grant.click();
  await expect(grant).not.toBeChecked();
  await expect(grant).toBeEnabled();
  await grant.click();
  await expect(grant).toBeChecked();
  // What was decided keeps showing what it rested on.
  await page.goto(`/approvals?agent=${DEMO_AGENTS.maya}`);
  await page.getByRole('radio', { name: 'Decided' }).click();
  await decided.locator('summary').first().click();
  await expect(decided.getByRole('link', originalPost)).toHaveAttribute('href', originalPostHref);
});

test('the same visible addresses, subject and body appear in consent and read-only approval', async ({
  page,
}) => {
  test.setTimeout(60_000);
  seedDemo();
  const store = postgres(databaseUrl);
  const addresses = ['alex-introduction@example.test', 'priya-introduction@example.test'];
  let proposalId: string;
  try {
    const [proposal] = await store<
      { id: string; agent_id: string; first_person_id: string; second_person_id: string }[]
    >`
      select id, agent_id, first_person_id, second_person_id from introduction_proposals
      where rationale = 'Alex’s evaluation experience fits Priya’s current support project.'
    `;
    proposalId = proposal.id;
    const [thread] =
      await store`insert into email_threads (agent_id) values (${proposal.agent_id}) returning id`;
    for (const [i, personId] of [proposal.first_person_id, proposal.second_person_id].entries()) {
      const [message] = await store`
        insert into email_messages (agent_id, resend_email_id, event, sender, subject, received_at, thread_id)
        values (${proposal.agent_id}, ${randomUUID()}, '{}', ${addresses[i]}, 'Synthetic introduction evidence', now(), ${thread.id})
        returning person_identity_id
      `;
      await store`update person_identities set person_id = ${personId} where id = ${message.person_identity_id}`;
    }
    await store`update introduction_proposals set disclosure_version = 2 where id = ${proposal.id}`;
  } finally {
    await store.end();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto(`/people/introductions/${proposalId}`);
  const to = `To ${addresses.join(', ')}`;
  const subject = 'Subject Introduction: Alex Chen and Priya Patel';
  await expect(page.getByText(to, { exact: true })).toBeVisible();
  await expect(page.getByText(subject, { exact: true })).toBeVisible();
  await expect(page.getByText('Both participants will see both email addresses.')).toBeVisible();
  const body = await page.locator('blockquote').textContent();
  expect(body).toContain('Hello Alex Chen and Priya Patel');

  for (const name of ['Alex Chen', 'Priya Patel']) {
    const party = page.getByRole('region', { name });
    await recordAnswer(page, name, `${name} agreed to the email preview.`);
    await expect(party.getByRole('button', { name: 'Record revocation' })).toBeVisible();
    await expect(party.getByText('Agreed', { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'View in Approvals' }).click();
  const draft = page.getByRole('article').filter({ hasText: addresses.join(', ') });
  await expect(draft.getByText(subject.replace('Subject ', ''), { exact: true })).toBeVisible();
  expect(await draft.locator('blockquote').textContent()).toBe(body);
  await expect(draft.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(draft.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
});
