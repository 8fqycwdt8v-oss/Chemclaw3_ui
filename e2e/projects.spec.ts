import { expect, test } from '@playwright/test';
import {
  fixtureState,
  newSessionId,
  openConversation,
  openSidebar,
  script,
  seedConversations,
  withBackend,
} from './multi.ts';

/**
 * Projects, against the fixture's stubs of the project routes, which answer in the shapes the pinned
 * contract gives them and only once switched on, so a spec that does not switch them on sees a
 * service without projects.
 */
test('projects: create one, move a conversation into it from its menu, rename it in place', async ({
  page,
  request,
  isMobile,
}) => {
  await withBackend(page, ['projects', 'rename']);
  const stamp = Date.now().toString(36);
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, turns: [{ durationMs: 300 }] });
  await script(request, { sessionId: sb, turns: [{ durationMs: 300 }] });
  await seedConversations(
    page,
    [
      { id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' },
      { id: `beta-${sb.slice(0, 6)}`, sessionId: sb, title: 'Beta' },
    ],
    `alpha-${sa.slice(0, 6)}`,
  );
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  await openSidebar(page, isMobile);

  // Create a project.
  const name = `Suzuki ${stamp}`;
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill(name);
  await page.getByRole('radio', { name: 'Teal' }).check({ force: true });
  await page.getByRole('button', { name: 'Create' }).click();
  const heading = page.getByRole('heading', { name: new RegExp(name) });
  await expect(heading).toBeVisible();

  // Move Beta into it with the menu, the way a keyboard does.
  await page.getByRole('button', { name: 'Actions for Beta' }).click();
  await page.getByRole('menuitem', { name: /Move to project/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(name) }).click();
  const group = page.getByRole('list', { name });
  await expect(group.getByRole('button', { name: /^Beta/ })).toBeVisible();
  await expect
    .poll(async () => (await fixtureState(request)).placements[sb] ?? null)
    .toBe((await fixtureState(request)).projects.find((p) => p.name === name)?.id);

  // Rename it in place; the service is told.
  await page.getByRole('button', { name: 'Actions for Beta' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Conversation name' });
  await expect(field).toBeFocused();
  await field.fill('Beta ligands');
  await field.press('Enter');
  await expect(group.getByRole('button', { name: /^Beta ligands/ })).toBeVisible();
  await expect.poll(async () => (await fixtureState(request)).titles[sb]).toBe('Beta ligands');

  // The filing survives a reload.
  await page.reload();
  await openSidebar(page, isMobile);
  await expect(
    page.getByRole('list', { name }).getByRole('button', { name: /^Beta ligands/ }),
  ).toBeVisible();
  // And opening it still works from inside the group.
  await openConversation(page, false, 'Beta ligands');
});

test('projects: a new conversation is made in the project being worked in', async ({
  page,
  request,
  isMobile,
}) => {
  await withBackend(page, ['projects', 'rename']);
  const stamp = Date.now().toString(36);
  const sa = newSessionId();
  const created = await request.post('http://127.0.0.1:4322/projects', {
    headers: { 'x-fixture-backend': 'projects' },
    data: { name: `Heck ${stamp}`, color: 'rose' },
  });
  const project = (await created.json()) as { id: string; name: string };
  await script(request, { sessionId: sa, turns: [{ durationMs: 300 }] });
  await seedConversations(
    page,
    [{ id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha', projectId: project.id }],
    `alpha-${sa.slice(0, 6)}`,
  );
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  await openSidebar(page, isMobile);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(page).toHaveURL(/\/c\/(?!alpha)/);
  await openSidebar(page, isMobile);
  await expect(
    page
      .getByRole('list', { name: project.name })
      .getByRole('button', { name: /^New conversation/ }),
  ).toBeVisible();
});

test('without the service’s routes the sidebar is the plain list', async ({ page, isMobile }) => {
  const sa = newSessionId();
  await seedConversations(page, [{ id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' }]);
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  await openSidebar(page, isMobile);
  await expect(page.getByRole('button', { name: /^Alpha/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No project' })).toHaveCount(0);
});
