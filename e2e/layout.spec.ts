import { expect, test } from '@playwright/test';
import { answered, asking, newSessionId, seedConversations } from './multi.ts';

/**
 * The app is a viewport-high shell whose panes scroll on their own. The page itself never scrolls:
 * if it did, the top bar, the attention strip and the sidebar would leave with it, and the offset
 * would follow the person into the next conversation.
 */

const PANELS = [
  '/activity',
  '/overview',
  '/jobs',
  '/review',
  '/skills',
  '/watches',
  '/protocols',
  '/artefacts',
];

const pageScroll = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const el = document.scrollingElement as Element;
    return { height: el.scrollHeight, inner: window.innerHeight, top: el.scrollTop };
  });

test('no screen scrolls the page, and the board scrolls inside its own region', async ({
  page,
  browserName,
  isMobile,
}) => {
  test.skip(
    browserName === 'webkit' && isMobile,
    'Playwright cannot send a mouse wheel to mobile WebKit; the desktop WebKit project covers it',
  );
  // Enough waiting conversations that the board is taller than a short window.
  await seedConversations(
    page,
    Array.from({ length: 14 }, (_, i) => ({
      id: `c-${i}`,
      sessionId: newSessionId(),
      title: `Solvent question ${i}`,
      messages: answered('q', { trace: [asking()] }),
    })),
  );
  await page.setViewportSize({ width: 1100, height: 380 });

  for (const path of PANELS) {
    await page.goto(path);
    await expect(page.getByRole('group', { name: 'What needs attention' })).toBeVisible();
    // Lazy panels fill in after the chrome; the page must stay inside the window throughout.
    // The panel's chunk has arrived once its loading line is gone.
    await expect(page.getByText(/^Loading/)).toHaveCount(0);
    const { height, inner } = await pageScroll(page);
    expect(height, `${path} makes the page scroll`).toBeLessThanOrEqual(inner);
  }

  await page.goto('/activity');
  const board = page.getByRole('heading', { name: 'Activity', level: 2 });
  await expect(board).toBeVisible();
  await page.mouse.move(600, 300);
  await page.mouse.wheel(0, 1_500);
  const scroller = page.locator('main > div.overflow-y-auto');
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  // The chrome stayed where it was.
  const strip = await page.getByRole('group', { name: 'What needs attention' }).boundingBox();
  expect(strip?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((await pageScroll(page)).top).toBe(0);

  // Leaving the board for a conversation carries nothing over: the app still fills the window.
  // Any row will do: the board orders rows by their question's time, which the seed does not fix,
  // and shows only the first few, so a named row may sit behind "Show more".
  const row = page.getByRole('region', { name: 'Needs you' }).getByRole('link').first();
  const href = await row.getAttribute('href');
  expect(href).toMatch(/^\/c\/c-\d+$/);
  await row.click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  const after = await pageScroll(page);
  expect(after.top).toBe(0);
  expect(after.height).toBeLessThanOrEqual(after.inner);
  const composer = await page.locator('#composer').boundingBox();
  expect((composer?.y ?? 0) + (composer?.height ?? 0)).toBeLessThanOrEqual(after.inner + 1);
});

for (const width of [390, 1440]) {
  test(`a real wheel on the board at ${width} px moves the board, never the page`, async ({
    page,
    browserName,
    isMobile,
  }) => {
    test.skip(
      browserName === 'webkit' && isMobile,
      'Playwright cannot send a mouse wheel to mobile WebKit; the desktop WebKit project covers it',
    );
    await seedConversations(
      page,
      Array.from({ length: 24 }, (_, i) => ({
        id: `w-${i}`,
        sessionId: newSessionId(),
        title: `Wheel question ${i}`,
        messages: answered('q', { trace: [asking()] }),
      })),
    );
    // Short enough that the board is taller than the window at either width.
    await page.setViewportSize({ width, height: 300 });
    await page.goto('/activity');
    await expect(page.getByRole('heading', { name: 'Activity', level: 2 })).toBeVisible();
    await page.mouse.move(Math.floor(width / 2), 200);
    await page.mouse.wheel(0, 4_000);
    const scroller = page.locator('main > div.overflow-y-auto');
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    const { top, height, inner } = await pageScroll(page);
    expect(top).toBe(0);
    expect(height).toBeLessThanOrEqual(inner);
    await expect(page.getByRole('group', { name: 'What needs attention' })).toBeInViewport();
  });
}
