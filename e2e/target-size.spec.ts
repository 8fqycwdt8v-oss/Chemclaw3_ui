import { expect, test, type Locator } from '@playwright/test';
import { answered, asking, newSessionId, openSidebar, seedConversations } from './multi.ts';

/**
 * A control may be drawn small if its hit area is not: 24 px for a pointer (WCAG 2.5.8) and 44 px for
 * a finger. The room is a pseudo-element, so it is read from computed style, not from the box.
 */

async function hitArea(control: Locator): Promise<{ width: number; height: number }> {
  return control.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const after = getComputedStyle(el, '::after');
    const grown = after.content !== 'none' && after.position === 'absolute';
    return {
      width: Math.max(box.width, grown ? parseFloat(after.width) : 0),
      height: Math.max(box.height, grown ? parseFloat(after.height) : 0),
    };
  });
}

test('the small controls of the bar, the list and the composer have a 44 px touch area', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'a coarse pointer');
  await seedConversations(page, [
    {
      id: 'c-asks',
      sessionId: newSessionId(),
      title: 'Asks',
      messages: answered('q', { trace: [asking()] }),
    },
  ]);
  await page.goto('/c/c-asks');
  const bar = page.locator('header');
  const controls: Locator[] = [
    bar.getByRole('button', { name: 'Conversations', exact: true }),
    bar.getByRole('button', { name: 'Switch conversation' }),
    bar.getByRole('button', { name: /^Notifications/ }),
    bar.getByRole('button', { name: /Account and build details/ }),
    bar.getByRole('button', { name: '1 needs you' }),
    page.getByRole('button', { name: 'Insert a structure' }),
    page.getByRole('button', { name: 'Attach a working file' }),
    page.getByRole('button', { name: 'Send', exact: true }),
  ];
  for (const control of controls) {
    const { width, height } = await hitArea(control);
    expect(width, (await control.getAttribute('aria-label')) ?? '').toBeGreaterThanOrEqual(44);
    expect(height, (await control.getAttribute('aria-label')) ?? '').toBeGreaterThanOrEqual(44);
  }

  await openSidebar(page, isMobile);
  for (const name of [/^Actions for Asks/, /to open the quick switcher/, /^New conversation/]) {
    const { height } = await hitArea(page.getByRole('button', { name }).first());
    expect(height, String(name)).toBeGreaterThanOrEqual(44);
  }
});
