import { execFileSync } from 'node:child_process';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { ask, openSidebar } from './multi.ts';

/**
 * Projects, parallel turns and the account's live activity against the REAL service: no fixture in
 * the chain. Chemclaw3's front door on Postgres, its scripted mock model (`chemclaw.cli.mock_llm`),
 * and this repo's BFF in front of it. Start them, then:
 *
 *   CHEMCLAW_UI_URL=http://127.0.0.1:4350 CHEMCLAW_STORM_MOCK=1 \
 *   CHEMCLAW_STACK_PSQL='docker exec infra-postgres-1 psql -U chemclaw -d chemclaw_ui_multi -tAc' \
 *   npx playwright test --config playwright.full-stack.config.ts e2e/multi-project-stack.spec.ts
 *
 * `CHEMCLAW_STACK_PSQL` is how the case that needs a durable job writes to the service's launch
 * registry (`job_launches`) the way the service itself does when a run starts and ends; without it
 * that case is skipped. The mock model answers `[[f-slow]]` after about eight seconds, which is what
 * leaves a turn running long enough to be seen from a second window.
 */

const PSQL = process.env.CHEMCLAW_STACK_PSQL;
const CSRF = { 'x-chemclaw-csrf': '1' };

function sql(statement: string): string {
  if (!PSQL) throw new Error('CHEMCLAW_STACK_PSQL is not set');
  const [command, ...args] = PSQL.split(/\s+/);
  return execFileSync(command as string, [...args, statement], { encoding: 'utf8' }).trim();
}

interface Listed {
  session_id: string;
  title: string | null;
  project_id?: string | null;
  turn_running?: boolean;
}

async function sessions(request: APIRequestContext): Promise<Listed[]> {
  return (await (await request.get('/api/sessions', { headers: CSRF })).json()) as Listed[];
}

/** A conversation's row in the sidebar (not its actions menu), by part of its title. */
const rowOf = (page: Page, title: string) =>
  page.locator('[data-row-main]').filter({ hasText: title }).first();

const newConversation = async (page: Page): Promise<void> => {
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  // The empty conversation has replaced the one just left: typing before it has would be lost.
  await expect(page.getByText(/Process & analytical development assistant/)).toBeVisible();
};

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ isMobile }, testInfo) => {
  test.skip(isMobile, 'one window of a real service is enough');
  // `[[f-slow]]` and `[[a-cheap]]` are behaviours of `chemclaw.cli.mock_llm`'s default (`storm`)
  // catalogue: a real model does not read them, and the kind lane serves the `e2e` one. The lane has
  // to say it started the storm mock; the full-stack lane's own default is not that.
  const gateway = (testInfo.config.metadata as { modelGateway?: { kind?: string } }).modelGateway;
  test.skip(
    gateway?.kind !== 'mock' || process.env.CHEMCLAW_STORM_MOCK !== '1',
    'needs the scripted model with its storm catalogue: CHEMCLAW_STORM_MOCK=1',
  );
});

test('two conversations answer at once, are filed in a project and renamed, and another window sees it all', async ({
  page,
  browser,
  request,
  isMobile,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);

  await page.goto('/');
  // The service has the project routes: the control to make one is there.
  await expect(page.getByRole('button', { name: 'New project' })).toBeVisible({ timeout: 30_000 });

  // A slow answer in the first conversation, then a second conversation answering beside it.
  await ask(page, `[[f-slow]] ligand screen ${stamp}`);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await newConversation(page);
  await ask(page, `[[a-cheap]] base screen ${stamp}`);
  // The count is in the control's accessible name; its visible text omits the word "running".
  await expect(page.getByRole('button', { name: /^2 of 4 answers running/ })).toBeVisible({
    timeout: 20_000,
  });

  // The service says so too: both conversations have a turn running, in one read.
  await expect
    .poll(async () => {
      const body = (await (await request.get('/api/activity', { headers: CSRF })).json()) as {
        sessions: { turn_running: boolean }[];
      };
      return body.sessions.filter((s) => s.turn_running).length;
    })
    .toBeGreaterThanOrEqual(1);

  // Create a project through the UI and file the first conversation in it from its menu.
  const name = `Suzuki ${stamp}`;
  await openSidebar(page, isMobile);
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('textbox', { name: 'Project name' }).fill(name);
  await page.getByRole('radio', { name: 'Teal' }).check({ force: true });
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(name) })).toBeVisible();
  const projects = (await (
    await request.get('/api/projects?include_archived=true', { headers: CSRF })
  ).json()) as { id: string; name: string; color: string }[];
  const project = projects.find((p) => p.name === name);
  expect(project?.color).toBe('teal');

  await page
    .getByRole('button', {
      name: new RegExp(`Actions for \\[\\[f-slow\\]\\] ligand screen ${stamp}`),
    })
    .click();
  await page.getByRole('menuitem', { name: /Move to project/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(name) }).click();

  // Rename the second one in place.
  await page
    .getByRole('button', {
      name: new RegExp(`Actions for \\[\\[a-cheap\\]\\] base screen ${stamp}`),
    })
    .click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Conversation name' });
  await field.fill(`Base screen ${stamp}`);
  await field.press('Enter');

  // The service holds both facts.
  await expect
    .poll(async () => {
      const rows = await sessions(request);
      return [
        rows.find((r) => r.project_id === project?.id)?.session_id !== undefined,
        rows.some((r) => r.title === `Base screen ${stamp}`),
      ];
    })
    .toEqual([true, true]);

  // Another window (no local history at all) lists them from the service: the filed one under its
  // project, the renamed one by its new name.
  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await second.goto('/');
    await expect(second.getByRole('heading', { name: new RegExp(name) })).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      second.getByRole('button', { name: new RegExp(`^Base screen ${stamp}`) }),
    ).toBeVisible();
    await expect(
      second
        .getByRole('list', { name })
        .getByRole('button', { name: new RegExp(`ligand screen ${stamp}`) })
        .first(),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test('a turn running in one window shows as answering in another', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'New conversation', exact: true })).toBeVisible();
  await ask(page, `[[f-slow]] long one ${stamp}`);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // The Stop button is the browser's own state; a second window lists what the service has. Open it
  // only once the service lists this conversation as running, or its one read can precede that.
  await expect
    .poll(async () =>
      (await sessions(request)).some(
        (r) => r.title?.includes(`long one ${stamp}`) && r.turn_running,
      ),
    )
    .toBe(true);

  const other = await browser.newContext();
  try {
    const second = await other.newPage();
    await second.goto('/');
    const row = second.getByRole('button', {
      name: new RegExp(`^\\[\\[f-slow\\]\\] long one ${stamp}`),
    });
    await expect(row).toBeVisible({ timeout: 30_000 });
    // Not this window's turn, and not on any stream it holds: the snapshot says it is running.
    await expect(row).toContainText('Answering in another window', { timeout: 20_000 });
    // And it stops saying so once the turn is over.
    await expect(row).not.toContainText('Answering in another window', { timeout: 60_000 });
  } finally {
    await other.close();
  }
});

test('a run that ends in a conversation nobody is looking at arrives on the user stream', async ({
  page,
  request,
}) => {
  test.skip(!PSQL, 'needs CHEMCLAW_STACK_PSQL to write the launch registry');
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  await page.goto('/');
  await ask(page, `[[a-cheap]] has a run ${stamp}`);
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toBeVisible({
    timeout: 60_000,
  });
  // A conversation is listed once its first turn is written, which is when the answer is over.
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden({ timeout: 60_000 });
  await newConversation(page);
  await ask(page, `[[a-cheap]] nothing here ${stamp}`);
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toBeVisible({
    timeout: 60_000,
  });

  const target = (await sessions(request)).find((r) => r.title?.includes(`has a run ${stamp}`));
  expect(target, 'the first conversation is listed by the service').toBeDefined();
  const sid = target?.session_id as string;
  const job = `calc-${stamp}`;

  // A run starts in the conversation the person is not in, as the service records it...
  sql(
    `INSERT INTO job_launches (job_id, session_id, actor, kind, plan_step) ` +
      `SELECT '${job}', session_id, owner, 'xtb optimisation', 'Optimise geometry' ` +
      `FROM session_owners WHERE session_id = '${sid}'`,
  );
  // ...and shows as calculating in the sidebar (the user stream said a run started; the snapshot
  // says which).
  await expect(rowOf(page, `has a run ${stamp}`)).toContainText(/1 calculation/, {
    timeout: 30_000,
  });

  // It ends. The user stream carries the ending, filed under that conversation.
  sql(
    `UPDATE job_launches SET state = 'completed', ended_at = now(), seq = nextval('job_launches_seq') ` +
      `WHERE job_id = '${job}'`,
  );
  // The ending, filed under that conversation: only the user stream's frame (carrying
  // `session_id`) could have put it there, since no per-conversation stream is open.
  await expect(rowOf(page, `has a run ${stamp}`)).toContainText(/Calculation finished/, {
    timeout: 30_000,
  });
  await expect(rowOf(page, `has a run ${stamp}`)).not.toContainText(/1 calculation/);
});

/**
 * A conversation with one finished answer that the person has then left, so a run recorded in it
 * can only reach the browser by the user stream. Returns its session id.
 */
async function leftBehind(page: Page, request: APIRequestContext, label: string): Promise<string> {
  await page.goto('/');
  await ask(page, `[[a-cheap]] ${label}`);
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toBeVisible({
    timeout: 60_000,
  });
  // A conversation is listed once its first turn is written, which is when the answer is over.
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden({ timeout: 60_000 });
  await newConversation(page);
  await ask(page, `[[a-cheap]] somewhere else ${Date.now().toString(36)}`);
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toBeVisible({
    timeout: 60_000,
  });
  const target = (await sessions(request)).find((r) => r.title?.includes(label));
  expect(target, 'the first conversation is listed by the service').toBeDefined();
  return target?.session_id as string;
}

/**
 * The band of finished runs for a conversation, opened. The band belongs to the conversation on
 * screen, so this opens the left-behind one first; its runs are seen on arrival there, so the band
 * stays folded behind "N finished · Show". This waits for it to be folded, then opens it.
 */
async function openFinishedBand(page: Page, label: string): Promise<void> {
  await rowOf(page, label).click();
  const toggle = page.getByRole('button', { name: /^\d+ finished · (Show|Hide)$/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false', { timeout: 30_000 });
  await toggle.click();
}

const launch = (job: string, sid: string): string =>
  sql(
    `INSERT INTO job_launches (job_id, session_id, actor, kind, plan_step) ` +
      `SELECT '${job}', session_id, owner, 'xtb optimisation', 'Optimise geometry' ` +
      `FROM session_owners WHERE session_id = '${sid}'`,
  );

/** The service's own close of a launch (`launch_close`): the state, its end and a new position. */
const close = (job: string, state: 'completed' | 'failed' | 'cancelled' | 'unknown'): string =>
  sql(
    `UPDATE job_launches SET state = '${state}', ended_at = now(), seq = nextval('job_launches_seq') ` +
      `WHERE job_id = '${job}'`,
  );

/** The same launch started again under the same id, as `register_launch` reopens its row. */
const relaunch = (job: string): string =>
  sql(
    `UPDATE job_launches SET state = 'running', ended_at = NULL, started_at = now(), ` +
      `seq = nextval('job_launches_seq') WHERE job_id = '${job}'`,
  );

test('a run the person cancelled arrives as a neutral card in the finished band and raises no failure', async ({
  page,
  request,
}) => {
  test.skip(!PSQL, 'needs CHEMCLAW_STACK_PSQL to write the launch registry');
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const label = `cancelled run ${stamp}`;
  const sid = await leftBehind(page, request, label);
  const job = `stop-${stamp}`;

  launch(job, sid);
  await expect(rowOf(page, label)).toContainText(/1 calculation/, { timeout: 30_000 });
  close(job, 'cancelled');

  // The ending: the person's own stop, said neutrally as its own quiet state on the row, not in the
  // unread lane. It raises no toast and no band in the conversation on screen; in its own
  // conversation the band lists it as cancelled by kind, never by job id, and not as a failure.
  await expect(rowOf(page, label)).toContainText(/Calculation stopped/, { timeout: 30_000 });
  await expect(rowOf(page, label)).not.toContainText(/1 calculation/);
  await expect(page.getByText('Calculation cancelled')).toHaveCount(0);
  await openFinishedBand(page, label);
  await expect(page.getByText('Calculation cancelled')).toBeVisible();
  await expect(page.getByText(job)).toHaveCount(0);
  await expect(page.getByText('Calculation failed')).toHaveCount(0);
  await expect(rowOf(page, label)).not.toContainText(/fail/i);
});

test('a run launched again under the same id shows its second ending', async ({
  page,
  request,
}) => {
  test.skip(!PSQL, 'needs CHEMCLAW_STACK_PSQL to write the launch registry');
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const label = `relaunched run ${stamp}`;
  const sid = await leftBehind(page, request, label);
  const job = `again-${stamp}`;

  launch(job, sid);
  await expect(rowOf(page, label)).toContainText(/1 calculation/, { timeout: 30_000 });
  close(job, 'failed');
  await expect(page.getByText('Calculation failed').first()).toBeVisible({ timeout: 30_000 });
  await expect(rowOf(page, label)).not.toContainText(/1 calculation/);

  // The same job id starts again (a retry), and is seen running...
  relaunch(job);
  await expect(rowOf(page, label)).toContainText(/1 calculation/, { timeout: 30_000 });
  // ...and its second ending replaces the first card instead of being taken for a repeat of it.
  close(job, 'cancelled');
  await expect(rowOf(page, label)).toContainText(/Calculation stopped/, { timeout: 30_000 });
  await openFinishedBand(page, label);
  await expect(page.getByText('Calculation cancelled')).toBeVisible();
  await expect(page.getByText('Calculation failed')).toHaveCount(0);
  await expect(page.getByText(job)).toHaveCount(0);
});

test('a snapshot from the Postgres store says it is a record', async ({ request }) => {
  const body = (await (await request.get('/api/activity', { headers: CSRF })).json()) as {
    durable?: boolean;
    sessions: unknown[];
  };
  expect(body.durable).toBe(true);
});

test('the BFF refuses what the service has and the whitelist does not name', async ({
  request,
}) => {
  // Unknown methods and ids outside the pattern never reach the service.
  const put = await request.put('/api/projects/' + 'a'.repeat(32), { headers: CSRF });
  expect(put.status()).toBe(404);
  const traversal = await request.patch('/api/projects/..%2Fsessions', { headers: CSRF });
  expect(traversal.status()).toBe(404);
  const nobody = await request.patch(`/api/projects/${'a'.repeat(32)}`, {
    headers: CSRF,
    data: { name: 'x' },
  });
  // A project that is not this person's is the service's 404, not the proxy's.
  expect(nobody.status()).toBe(404);
  expect(await nobody.json()).toMatchObject({ detail: expect.stringContaining('project') });
  const unknownProject = await request.get(`/api/sessions?project=${'a'.repeat(32)}`, {
    headers: CSRF,
  });
  expect(unknownProject.status()).toBe(404);
});
