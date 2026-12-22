import { randomUUID } from 'node:crypto';

import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { agentLinks } from '../apps/web/src/lib/agent-links';
import { chooseMode, openPanel, openRoutine } from './workspace-nav';

const sql = postgres(
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@localhost:5432/orbit_test',
);
const id = randomUUID(),
  thread = randomUUID(),
  connection = randomUUID(),
  intent = randomUUID(),
  message = randomUUID();
const actor = 'admin@example.com';
const conversation = (page: Page) =>
  page.getByRole('region', { name: 'Conversation with @fixture_peer' });
let paused: boolean;
test.beforeAll(async () => {
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  paused = controls!.paused;
  await sql`UPDATE controls SET paused=false WHERE id=1`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,enabled_tools) VALUES(${id},'DM browser fixture','fixture','live','["x_dm.reply"]')`;
  const [configuration] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${id},1,config||'{"name":"DM browser fixture"}'::jsonb,${actor} FROM templates WHERE id='sales' RETURNING id`;
  await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,connection_id,encrypted_token,ai_reply_approved_at,ai_reply_approved_by) VALUES(${id},'610001','fixture_inbox',${connection},'fixture',now(),${actor})`;
  await sql`INSERT INTO x_dm_threads(id,agent_id,account_id,conversation_id,peer_id,identity_id,peer_handle,last_message_at) VALUES(${thread},${id},'610001','610001-610002','610002',observe_person_identity('x','610002'),'fixture_peer',now())`;
  await sql`INSERT INTO action_intents(id,agent_id,action_type,recipients,payload,review_status,decision,idempotency_key) VALUES(${intent},${id},'x_dm.reply','["x:610002"]',${sql.json({ connectionId: connection, messageId: message, eventId: '101', accountId: '610001', conversationId: '610001-610002', threadId: thread })},'pending','needs-approval',${'x_dm.reply:' + message})`;
  await sql`INSERT INTO x_dm_messages(id,agent_id,account_id,connection_id,thread_id,event_id,sender_id,occurred_at,body,status,draft,intent_id) VALUES(${message},${id},'610001',${connection},${thread},'101','610002',now(),'Private browser fixture question','Draft','A synthetic answer.\n\nReply STOP to opt out.',${intent})`;
  await sql`INSERT INTO simulation_runs(id,agent_id,configuration_id,origin,channel,input,actor,status,expires_at,result)
    VALUES(${message},${id},${configuration!.id},'channel','x_dm','Private browser fixture question','system:x-dm','completed',now(),
      ${sql.json({
        steps: [],
        actions: [],
        error: null,
        modelCalls: [
          {
            channel: 'x_dm',
            stage: 'main',
            generation: 1,
            configurationId: configuration!.id,
            profile: { modelId: 'fixture/private', maxOutputTokens: 4500, temperature: 0 },
          },
        ],
      })})`;
});
test.afterAll(async () => {
  await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
  for (const table of [
    'usage_counters',
    'policy_decisions',
    'outbound_actions',
    'action_intents',
    'simulation_runs',
    'agent_configurations',
  ])
    await sql`DELETE FROM ${sql(table)} WHERE agent_id=${id}`;
  await sql`DELETE FROM agents WHERE id=${id}`;
  await sql`UPDATE controls SET paused=${paused} WHERE id=1`;
  await sql.end();
});

test('X DM model calls are visible in History with a link to the thread', async ({ page }) => {
  await page.goto('/login', { waitUntil: 'domcontentloaded' });
  await page.getByLabel(/^Email/).fill(actor);
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(agentLinks.run(id, message), { waitUntil: 'domcontentloaded' });
  const dmRun = page.locator(`#run-${message}[data-channel="x_dm"]`);
  await expect(dmRun.locator(':scope > summary')).toBeFocused();
  await dmRun.getByText('Details', { exact: true }).click();
  await dmRun.getByText('Main · Call 1', { exact: true }).click();
  await expect(dmRun.getByText('fixture/private', { exact: true })).toBeVisible();
  await expect(dmRun.getByText('4,500 tokens', { exact: true })).toBeVisible();
  await expect(dmRun.getByText('Provider default', { exact: true }).first()).toBeVisible();
  await dmRun.getByRole('link', { name: 'View X DM thread' }).click();
  await expect(page).toHaveURL(/\/conversations\?.*dmThread=/);
  await expect(
    conversation(page).getByText('Private browser fixture question', { exact: true }),
  ).toBeVisible();
});

test('authenticated account settings and mobile private thread review', async ({ page }) => {
  test.setTimeout(90000);
  const settings = agentLinks.abilities(id, 'x');
  await page.goto(settings);
  await expect(page).toHaveURL(/login/);
  await page.getByLabel(/^Email/).fill(actor);
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await page.goto(settings);
  const messages = await openRoutine(page, 'Answer direct messages');
  await chooseMode(messages, 'Ask me first');
  await openPanel(messages);
  await expect(messages.getByText('Reconnect X to allow direct messages.')).toBeVisible();
  await messages.getByRole('link', { name: 'Fix it' }).click();
  await page.route('https://x.com/i/oauth2/authorize**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('scope')?.split(' ')).toEqual(
      expect.arrayContaining(['dm.read', 'dm.write', 'tweet.write']),
    );
    const callback = new URL('/api/x/oauth/callback', 'http://127.0.0.1:3027');
    callback.search = new URLSearchParams({
      state: params.get('state')!,
      code: 'fixture-dm-' + params.get('code_challenge'),
    }).toString();
    await route.fulfill({
      contentType: 'text/html',
      body: '<a href="' + callback.href.replaceAll('&', '&amp;') + '">Authorize fixture inbox</a>',
    });
  });
  await page.getByRole('button', { name: 'Reconnect with X' }).click();
  await page.getByRole('link', { name: 'Authorize fixture inbox' }).click();
  await expect(page).toHaveURL(/xConnection=connected/);
  // The synthetic inbound event belongs to the newly enabled reply interval.
  await sql`UPDATE x_dm_messages SET occurred_at=now() WHERE id=${message}`;
  await openRoutine(page, 'Answer direct messages');
  await expect(messages.getByRole('radio', { name: 'Ask me first' })).toBeChecked();
  await expect(messages.getByText(/Reconnect X to allow direct messages/)).toHaveCount(0);
  await sql`INSERT INTO x_dm_messages(thread_id,agent_id,account_id,connection_id,event_id,sender_id,occurred_at,body,status)
    SELECT ${thread},${id},'610001',${connection},n::text,'610001',now()+interval '1 minute','Later synthetic message','History'
    FROM generate_series(200,250) n`;
  await page.goto('/approvals');
  await expect(page.getByText('Private browser fixture question')).toHaveCount(0);
  await page
    .getByRole('listitem')
    .filter({ hasText: 'DM browser fixture wants to answer a direct message on X' })
    .getByRole('link', { name: 'Open the conversation' })
    .click();
  await expect(page.locator('#dm-' + intent)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('link', { name: 'Newer messages' })).toBeVisible();
  await page.getByRole('link', { name: 'Newer messages' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: 'Older messages' }).click();
  await expect(
    conversation(page).getByText('Private browser fixture question', { exact: true }),
  ).toBeVisible();
  const answer = page.locator('#dm-' + intent);
  await expect(answer.getByText('Reply STOP to opt out.', { exact: true })).toBeVisible();
  await expect(answer.getByRole('textbox')).toHaveCount(0);
  await answer.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(answer.getByLabel('Edit the answer')).toHaveValue('A synthetic answer.');
  await answer.getByLabel('Edit the answer').fill('Updated fixture reply');
  await answer.getByRole('button', { name: 'Approve with edits' }).click();
  await expect(answer.getByText('Queued', { exact: true })).toBeVisible();
  await expect(answer).toBeFocused();
  expect((await sql`SELECT draft FROM x_dm_messages WHERE id=${message}`)[0]?.draft).toContain(
    'Updated fixture reply',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
