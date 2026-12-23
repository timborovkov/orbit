import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { openAgentPlace } from './workspace-nav';

const handbook = 'The handbook travel policy requires advance approval.';

async function inspectHandbook(page: Page, agentId: string) {
  await page.goto(`/agents/${agentId}`);
  await openAgentPlace(page, 'knowledge');
  await page.getByRole('searchbox', { name: 'Question' }).fill('handbook travel policy');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  return page.getByRole('region', { name: /^See what .* would find$/ });
}

/** Without any document there is nothing to look things up in. */
async function expectNothingShared(page: Page, agentId: string) {
  await page.goto(`/agents/${agentId}`);
  await openAgentPlace(page, 'knowledge');
  const known = page.getByRole('region', { name: 'What it knows', exact: true });
  await expect(known.getByRole('link', { name: /^Shared libraries/ })).toContainText('None');
  await expect(page.getByRole('main')).not.toContainText('Travel handbook');
  await expect(page.getByRole('searchbox', { name: 'Question' })).toHaveCount(0);
}

test('admins share one indexed handbook and source access follows current grants', async ({
  page,
  request,
}) => {
  test.setTimeout(90000);
  const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
  try {
    await truncateWorkspaceFixtures(
      sql,
      'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
    );
    const agentIds: Record<string, string> = {};
    for (const name of ['Sarah', 'John', 'Maya']) {
      const [agent] = await sql`
        INSERT INTO agents(name,mission) VALUES (${name},'Answer handbook questions') RETURNING id
      `;
      await sql`
        INSERT INTO agent_configurations(agent_id,version,config,actor)
        SELECT ${agent.id},1,config || jsonb_build_object('name', ${name}::text),'test'
        FROM templates WHERE id='support'
      `;
      agentIds[name] = agent.id;
    }
    await page.setViewportSize({ width: 1440, height: 950 });
    await page.goto('/login');
    await page.getByLabel(/^Email/).fill('admin@example.com');
    await page.getByLabel(/^Password/).fill('test-only-password-123456');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page
      .getByRole('navigation', { name: 'Workspace', exact: true })
      .getByRole('link', { name: 'Library' })
      .click();
    await expect(page.getByRole('heading', { name: 'No libraries yet' })).toBeVisible();

    const trigger = page.getByRole('button', { name: 'New library' });
    await trigger.click();
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    await expect(name).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.click();
    await name.fill('Travel handbook');
    await page.getByRole('button', { name: 'Create library' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.getByRole('link', { name: /^Open Travel handbook/ }).click();
    await expect(
      page.getByRole('heading', { name: 'Travel handbook', exact: true, level: 1 }),
    ).toBeVisible();
    const libraryUrl = page.url();

    const documents = page.getByRole('region', { name: 'Documents', exact: true });
    await page.getByRole('button', { name: 'Add to Travel handbook' }).click();
    const panel = page.getByRole('dialog');
    await panel
      .getByLabel('File', { exact: true })
      .last()
      .setInputFiles({
        name: 'handbook.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(handbook),
      });
    await panel.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(panel).toBeHidden();
    const documentRow = documents.getByRole('link', { name: /^handbook/ });
    await expect(documentRow).toContainText('Ready', { timeout: 20000 });

    const access = (name: string) => page.getByRole('switch', { name, exact: true });
    for (const name of ['Sarah', 'John']) {
      await access(name).click();
      await expect(access(name)).toBeChecked();
      await expect(access(name)).toBeEnabled();
    }
    await expect(access('Maya')).not.toBeChecked();

    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').click();
    const shared = page.getByRole('region', { name: 'Travel handbook', exact: true });
    await expect(shared).toContainText('Used by John, Sarah');
    await page.getByRole('searchbox', { name: 'Find a document' }).fill('nothing like it');
    await page.keyboard.press('Enter');
    await expect(shared).toBeHidden();
    await page.getByRole('searchbox', { name: 'Find a document' }).fill('handb');
    await page.keyboard.press('Enter');
    await expect(shared.getByRole('link', { name: /^handbook/ })).toContainText('Ready');

    const sharedRows = await sql`
      SELECT document.id, document.object_key,
        (SELECT count(*)::int FROM knowledge_chunks WHERE document_id=document.id) AS chunks,
        (SELECT count(*)::int FROM jobs WHERE type='knowledge.process.shared'
          AND payload->>'documentId'=document.id::text) AS jobs
      FROM knowledge_documents AS document
      WHERE library_id IS NOT NULL
    `;
    expect(sharedRows).toHaveLength(1);
    expect(sharedRows[0]).toMatchObject({ chunks: 1, jobs: 1 });
    expect(sharedRows[0].object_key).toMatch(/^knowledge-libraries\//);
    const sourcePath = (agentId: string) =>
      `/agents/${agentId}/knowledge/sources/${sharedRows[0].id}`;

    await page.goto(`/agents/${agentIds.Sarah}`);
    await openAgentPlace(page, 'knowledge');
    await expect(
      page
        .getByRole('region', { name: 'What it knows', exact: true })
        .getByRole('link', { name: /^Travel handbook/ }),
    ).toContainText('Shared library, 1 document');

    for (const name of ['Sarah', 'John']) {
      const inspector = await inspectHandbook(page, agentIds[name]);
      await expect(inspector.getByText(handbook, { exact: true })).toBeVisible();
      await inspector.locator('summary', { hasText: 'Details' }).click();
      const citation = inspector.getByRole('link', { name: 'handbook.txt' });
      await expect(citation).toHaveAttribute('href', sourcePath(agentIds[name]));
      const source = await page.request.get(sourcePath(agentIds[name]));
      expect(source.status()).toBe(200);
      expect(source.headers()['cache-control']).toContain('no-store');
      expect(source.headers()['content-disposition']).toContain('attachment');
      expect(await source.text()).toBe(handbook);
    }
    expect((await request.get(sourcePath(agentIds.Sarah))).status()).toBe(404);

    await expectNothingShared(page, agentIds.Maya);
    expect((await page.request.get(sourcePath(agentIds.Maya))).status()).toBe(404);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(libraryUrl);
    await access('John').click();
    await expect(access('John')).not.toBeChecked();
    await expect(access('John')).toBeEnabled();
    await expect(access('Sarah')).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link').click();
    await expect(shared).toContainText('Used by Sarah');
    await expect(shared).not.toContainText('John');

    await expectNothingShared(page, agentIds.John);
    expect((await page.request.get(sourcePath(agentIds.John))).status()).toBe(404);
    const sarah = await inspectHandbook(page, agentIds.Sarah);
    await expect(sarah.getByText(handbook, { exact: true })).toBeVisible();
    expect((await page.request.get(sourcePath(agentIds.Sarah))).status()).toBe(200);

    await page.goto(libraryUrl);
    await documentRow.click();
    const actions = page.getByRole('button', { name: 'Actions for handbook' });
    await actions.click();
    await page.getByRole('menuitem', { name: 'Read it again' }).click();
    const completedSharedJobs = async () => {
      const [row] = await sql`
        SELECT count(*)::int AS total FROM jobs
        WHERE type='knowledge.process.shared' AND status='completed'
          AND payload->>'documentId'=${sharedRows[0].id}
      `;
      return row.total;
    };
    await expect.poll(completedSharedJobs).toBe(2);

    await actions.click();
    const fileChooser = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: 'Replace with another file…' }).click();
    const revisedHandbook = 'The updated handbook travel policy requires manager approval.';
    await (
      await fileChooser
    ).setFiles({
      name: 'handbook.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(revisedHandbook),
    });
    await expect.poll(completedSharedJobs).toBe(3);
    const revised = await page.request.get(sourcePath(agentIds.Sarah));
    expect(await revised.text()).toBe(revisedHandbook);

    await actions.click();
    await page.getByRole('menuitem', { name: 'Delete…' }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(page).toHaveURL(libraryUrl);
    await expect(documents.getByText(/^No documents yet/)).toBeVisible();
    expect((await page.request.get(sourcePath(agentIds.Sarah))).status()).toBe(404);
  } finally {
    await sql.end();
  }
});
