import { expect, test } from '@playwright/test';
import { answered, asking, newSessionId, seedConversations } from './multi.ts';

/**
 * After every switch the caret is in the composer, so the chords that jump to what needs the
 * person have to work from there without touching what was typed.
 */

async function seed(page: import('@playwright/test').Page): Promise<void> {
  await seedConversations(page, [
    { id: 'c-here', sessionId: newSessionId(), title: 'Here', messages: answered('q') },
    {
      id: 'c-asks',
      sessionId: newSessionId(),
      title: 'Asks',
      messages: answered('q', { trace: [asking()] }),
    },
  ]);
}

test('Mod+Alt+Down jumps to what needs you from inside the composer, and types nothing', async ({
  page,
}) => {
  await seed(page);
  await page.goto('/c/c-here');
  const composer = page.locator('#composer-input');
  await composer.fill('N-Boc protected amine');
  await composer.press('Home');
  await composer.press('Shift+ArrowRight');
  await page.keyboard.press('ControlOrMeta+Alt+ArrowDown');
  await expect(page).toHaveURL(/\/c\/c-asks$/);

  // What was typed is where it was left.
  await page.goBack();
  await expect(composer).toHaveValue('N-Boc protected amine');
});

test('Alt+Shift+Down works from the composer where Option does not move the caret', async ({
  page,
}) => {
  await seed(page);
  await page.goto('/c/c-here');
  const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  const composer = page.locator('#composer-input');
  await composer.fill('first line\nsecond line');
  await composer.press('Alt+Shift+ArrowDown');
  if (mac) {
    // Option+Shift+Down extends the selection there; the chord is not ours.
    await expect(page).toHaveURL(/\/c\/c-here$/);
  } else {
    await expect(page).toHaveURL(/\/c\/c-asks$/);
    await page.goBack();
  }
  await expect(composer).toHaveValue('first line\nsecond line');
});
