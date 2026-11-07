import { expect, test } from '@playwright/test';

/** Theme, keyboard and the mobile layout — none of which the unit suite can observe. */

test('the theme choice survives a reload', async ({ page, isMobile }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', /light|dark/);

  // On a phone the choice lives in the account menu, where there is room for it.
  await page
    .getByRole('button', { name: isMobile ? /Account and build details/ : /^Theme:/ })
    .click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await page.reload();
  // The boot script runs before the stylesheet, so this is also the no-flash assertion.
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  // The menu says which one is chosen: a tick that is actually drawn, not only the state.
  await page
    .getByRole('button', { name: isMobile ? /Account and build details/ : /^Theme:/ })
    .click();
  const chosen = page.getByRole('menuitemradio', { name: 'Dark' });
  await expect(chosen).toHaveAttribute('aria-checked', 'true');
  const tick = await chosen.locator('.lucide-check').boundingBox();
  expect(tick?.width ?? 0).toBeGreaterThan(8);
  await expect(
    page.getByRole('menuitemradio', { name: 'Light' }).locator('.lucide-check'),
  ).toHaveCount(0);
});

for (const width of [390, 320]) {
  test(`nothing scrolls the page sideways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    for (const path of ['/', '/activity']) {
      await page.goto(path);
      await expect(page.getByRole('group', { name: 'What needs attention' })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} is wider than the ${width}px window`).toBeLessThanOrEqual(0);
    }
  });
}

test('a skip link is the first thing a keyboard reaches', async ({ page, browserName }) => {
  test.skip(
    browserName === 'webkit',
    'Safari\'s Tab skips links unless "Press Tab to highlight each item" is on (Option+Tab otherwise)',
  );
  await page.goto('/');
  // The tab order only means anything once the app has rendered its controls.
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toBeVisible();

  // Chromium's first Tab moves focus off the document before entering the page, so "first" is
  // about the first element the tab order actually lands on, not the first keypress. Walk until
  // focus leaves <body> and assert on where it first stopped — the claim is that nothing in the
  // app comes before the skip link, so any other landing spot is a failure.
  let landed = 'body';
  for (let i = 0; i < 3 && landed === 'body'; i += 1) {
    await page.keyboard.press('Tab');
    landed = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'body';
      return `${el.tagName.toLowerCase()}:${(el.textContent ?? '').trim().slice(0, 40)}`;
    });
  }

  expect(landed).toBe('a:Skip to conversation');
});

test('the composer shows a focus ring', async ({ page }) => {
  await page.goto('/');
  const box = page.getByPlaceholder(/Ask about a reaction/);
  await box.focus();
  // The wrapper carries the ring, because the textarea has no border of its own.
  const shadow = await box.evaluate(
    (el) => getComputedStyle(el.parentElement as HTMLElement).boxShadow,
  );
  expect(shadow).not.toBe('none');
});

test.describe('mobile', () => {
  test.skip(({ isMobile }) => !isMobile, 'covers the drawer layout only');

  test('the conversation list is reachable, and Reset app is in the account menu', async ({
    page,
  }) => {
    await page.goto('/');
    // The sidebar column is gone at this width; everything must come through the drawer.
    // `exact` matters: a conversation row and its action menu both mention the same title.
    const newConversation = page.getByRole('button', { name: 'New conversation', exact: true });
    await expect(newConversation).toBeHidden();

    await page.getByRole('button', { name: 'Conversations' }).click();

    await expect(newConversation).toBeVisible();
    await expect(page.getByRole('button', { name: /^More/ })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(newConversation).toBeHidden();

    await page.getByRole('button', { name: /Account and build details/ }).click();
    await expect(page.getByRole('menuitem', { name: /Reset app/ })).toBeVisible();
  });

  test('Enter inserts a newline instead of sending', async ({ page }) => {
    await page.goto('/');
    const box = page.getByPlaceholder(/Ask about a reaction/);
    await box.fill('first line');
    await box.press('Enter');
    await box.type('second line');

    await expect(box).toHaveValue('first line\nsecond line');
  });

  test('the composer sits above the bottom of the viewport', async ({ page }) => {
    await page.goto('/');
    const box = await page.locator('#composer').boundingBox();
    const height = page.viewportSize()?.height ?? 0;
    expect(box).not.toBeNull();
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height + 1);
  });
});
