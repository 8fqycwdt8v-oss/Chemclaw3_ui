import { expect, test } from '@playwright/test';
import { ask, newSessionId, openConversation, script, seedConversations } from './multi.ts';

/**
 * Work that finishes in a conversation the person is not looking at says so in the corner of the
 * one they are, with a way there, and the tab title and icon carry the count.
 */

async function twoConversations(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  turn: {
    durationMs: number;
    text: string;
    jobs?: { jobId: string; runMs: number; via: 'events' }[];
  },
) {
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, turns: [turn] });
  await script(request, { sessionId: sb, turns: [{ durationMs: 500 }] });
  await seedConversations(
    page,
    [
      { id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' },
      { id: `beta-${sb.slice(0, 6)}`, sessionId: sb, title: 'Beta' },
    ],
    `alpha-${sa.slice(0, 6)}`,
  );
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  return { alpha: `alpha-${sa.slice(0, 6)}`, beta: `beta-${sb.slice(0, 6)}` };
}

test('an answer that ends elsewhere is a toast, and "Open" goes there without reloading', async ({
  page,
  request,
  isMobile,
}) => {
  const { alpha } = await twoConversations(page, request, {
    durationMs: 2_500,
    text: 'Alpha result is ready',
  });
  // A reload would end the turns running here; the marker proves there was none.
  await page.evaluate(() => ((window as unknown as Record<string, unknown>).marker = 'same page'));
  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await openConversation(page, isMobile, 'Beta');

  const region = page.getByRole('region', { name: 'Notifications' });
  await expect(region).toContainText('Answer ready', { timeout: 15_000 });
  await expect(region).toContainText('Alpha');
  await expect(region).toContainText('Alpha result is ready');

  await region.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${alpha}`));
  expect(await page.evaluate(() => (window as unknown as Record<string, unknown>).marker)).toBe(
    'same page',
  );
  await expect(region).toBeHidden();
});

test('a toast hides itself, and not while the pointer is on it', async ({
  page,
  request,
  isMobile,
}) => {
  test.skip(isMobile, 'hover is a pointer behaviour');
  await twoConversations(page, request, { durationMs: 1_500, text: 'Quick result' });
  await ask(page, 'Alpha question');
  await openConversation(page, false, 'Beta');
  const region = page.getByRole('region', { name: 'Notifications' });
  await expect(region).toContainText('Answer ready', { timeout: 15_000 });
  // That a notice waits out the pointer for its whole time is pinned with fake timers in
  // `tests/toasts.test.tsx`; here the browser shows it is still there while pointed at, and goes
  // once the pointer leaves.
  await region.hover();
  await expect(region).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(region).toBeHidden({ timeout: 15_000 });
});

test('a calculation that ends elsewhere is a card, not a second notice, and the history keeps it', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(45_000);
  const jobId = `calc-${newSessionId().slice(0, 8)}`;
  await twoConversations(page, request, {
    durationMs: 600,
    text: 'Started the run',
    jobs: [{ jobId, runMs: 2_000, via: 'events' }],
  });
  await ask(page, 'Alpha question');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Started the run',
  );
  // The text streams before the turn is over: leaving now would make the answer's own ending a
  // toast from elsewhere, which is not what this case counts.
  await expect(page.getByRole('button', { name: 'Stop' })).toBeHidden();
  await openConversation(page, isMobile, 'Beta');
  // It ended in the other conversation, so nothing on this screen says it but the notice.
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText(
    'Calculation finished',
    { timeout: 25_000 },
  );
  await expect(page.getByRole('region', { name: 'Finished background jobs' })).toHaveCount(0);

  // Nothing that is gone from the screen is lost: the account menu lists it.
  await page.getByRole('button', { name: /Account and build details/ }).click();
  await page.getByRole('menuitem', { name: 'Notifications' }).click();
  const history = page.getByRole('dialog', { name: 'Notifications' });
  await expect(history.getByText('Calculation finished', { exact: true })).toBeVisible();
});

test('the bell counts what is new, clears when the list is opened, and the list survives a reload', async ({
  page,
  request,
  isMobile,
}) => {
  await twoConversations(page, request, { durationMs: 1_500, text: 'Quick result' });
  await ask(page, 'Alpha question');
  await openConversation(page, isMobile, 'Beta');
  await expect(page.getByRole('region', { name: 'Notifications' })).toContainText('Answer ready', {
    timeout: 15_000,
  });
  const bell = page.getByRole('button', { name: 'Notifications, 1 unread' });
  await expect(bell).toBeVisible();

  await bell.click();
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  // A title and a way to close it that are on screen, not only named.
  await expect(panel.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(panel.getByText('Answer ready', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeFocused();

  // The count started again from the opening, and the list is still there after a reload.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Notifications', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Notifications' }).getByText('Answer ready', { exact: true }),
  ).toBeVisible();
});
