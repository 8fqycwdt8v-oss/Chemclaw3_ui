import { expect, test, type Page } from '@playwright/test';
import {
  FIXTURE,
  newSessionId,
  openConversation,
  script,
  seedConversations,
  withBackend,
} from './multi.ts';

/**
 * The desktop notification of a conversation that ends while the tab is in the background: it names
 * the project and the result (never a raw job id) and clicking it opens that conversation.
 *
 * A browser test cannot show the operating system's notification centre, so `Notification` is
 * replaced by a recorder that is `granted` and keeps every instance. What it proves is what the app
 * hands to the OS and what its click handler does; where macOS draws it is not tested here.
 */

/** Installed before any page script: a granted `Notification` that records what it was given. */
async function recordNotifications(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const made: { title: string; body: string; tag: string; instance: unknown }[] = [];
    class RecordingNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = (): Promise<NotificationPermission> => Promise.resolve('granted');
      onclick: (() => void) | null = null;
      constructor(title: string, options: { body: string; tag: string }) {
        made.push({ title, body: options.body, tag: options.tag, instance: this });
      }
      close(): void {}
    }
    Object.defineProperty(window, 'Notification', { value: RecordingNotification });
    Object.defineProperty(window, '__made', { value: made });
  });
}

/** What the page has handed to `new Notification`, without the instances. */
const made = (page: Page): Promise<{ title: string; body: string; tag: string }[]> =>
  page.evaluate(() =>
    (window as unknown as { __made: { title: string; body: string; tag: string }[] }).__made.map(
      ({ title, body, tag }) => ({ title, body, tag }),
    ),
  );

/** Put the tab in the background the way switching to another app does. */
async function goBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

interface Setup {
  alpha: string;
  beta: string;
}

/** Alpha sits in the project "Suzuki"; the person has opted in, with or without details. */
async function arrange(
  page: Page,
  request: import('@playwright/test').APIRequestContext,
  options: { details: boolean; turn: Parameters<typeof script>[1]['turns'] },
): Promise<Setup> {
  await withBackend(page, ['projects', 'rename']);
  await recordNotifications(page);
  const created = await request.post(`${FIXTURE}/projects`, {
    data: { name: 'Suzuki', color: 'teal' },
    headers: { 'x-fixture-backend': 'projects' },
  });
  expect(created.ok()).toBe(true);
  const project = (await created.json()) as { id: string };
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, turns: options.turn });
  await script(request, { sessionId: sb, turns: [{ durationMs: 400 }] });
  await seedConversations(
    page,
    [
      { id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha', projectId: project.id },
      { id: `beta-${sb.slice(0, 6)}`, sessionId: sb, title: 'Beta' },
    ],
    `alpha-${sa.slice(0, 6)}`,
  );
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  // The opt-in, the way a person gives it: the account menu's notification settings.
  await page.getByRole('button', { name: /Account and build details/ }).click();
  await page.getByRole('menuitem', { name: 'Notifications' }).click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await panel.getByRole('switch', { name: 'Notify me when work finishes' }).click();
  if (options.details) {
    await panel.getByRole('switch', { name: 'Show details in notifications' }).click();
  }
  await panel.getByRole('button', { name: 'Close' }).click();
  return { alpha: `alpha-${sa.slice(0, 6)}`, beta: `beta-${sb.slice(0, 6)}` };
}

async function askAndLeave(page: Page, isMobile: boolean): Promise<void> {
  await page.getByPlaceholder(/Ask about a reaction/).fill('Alpha question');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await openConversation(page, isMobile, 'Beta');
  await goBackground(page);
}

test('a calculation that ends while the tab is hidden notifies with project and result, and a click opens it', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(60_000);
  const jobId = `calc-${newSessionId().slice(0, 12)}`;
  const { alpha } = await arrange(page, request, {
    details: true,
    turn: [
      {
        durationMs: 600,
        text: 'Started the run',
        jobs: [{ jobId, runMs: 3_000, via: 'events' }],
      },
    ],
  });
  await askAndLeave(page, isMobile);

  await expect
    .poll(async () => (await made(page)).map((n) => n.title), { timeout: 30_000 })
    .toContain('Calculation finished');
  const all = await made(page);
  const finished = all.find((n) => n.title === 'Calculation finished');
  expect(finished, JSON.stringify(all)).toBeDefined();
  expect(finished?.body).toMatch(/^Suzuki · Alpha/);
  // Plain words: no raw job id anywhere a person can read it.
  for (const n of all) {
    expect(n.title + n.body).not.toContain(jobId);
    expect(n.title + n.body).not.toMatch(/calc-[0-9a-f]{8}/);
  }

  // Clicking it brings the tab forward and opens the conversation it is about.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const list = (window as unknown as { __made: { title: string; instance: unknown }[] }).__made;
    const hit = list.find((n) => n.title === 'Calculation finished');
    (hit?.instance as { onclick: () => void }).onclick();
  });
  await expect(page).toHaveURL(new RegExp(`/c/${alpha}$`));
});

test('an answer that ends while the tab is hidden says "Answer ready" with project, title and first line', async ({
  page,
  request,
  isMobile,
}) => {
  const { alpha } = await arrange(page, request, {
    details: true,
    turn: [{ durationMs: 2_000, text: 'Yield is 82 percent' }],
  });
  await askAndLeave(page, isMobile);
  await expect.poll(async () => (await made(page)).length, { timeout: 20_000 }).toBe(1);
  const [only] = await made(page);
  expect(only?.title).toBe('Answer ready');
  expect(only?.body).toBe('Suzuki · Alpha question: Yield is 82 percent');

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const list = (window as unknown as { __made: { instance: unknown }[] }).__made;
    (list[0]?.instance as { onclick: () => void }).onclick();
  });
  await expect(page).toHaveURL(new RegExp(`/c/${alpha}$`));
});

test('without the details switch a notification says only that something finished', async ({
  page,
  request,
  isMobile,
}) => {
  await arrange(page, request, {
    details: false,
    turn: [{ durationMs: 2_000, text: 'Yield is 82 percent' }],
  });
  await askAndLeave(page, isMobile);
  await expect.poll(async () => (await made(page)).length, { timeout: 20_000 }).toBe(1);
  const [only] = await made(page);
  expect(only).toMatchObject({ title: 'Chemclaw', body: 'Answer ready' });
});
