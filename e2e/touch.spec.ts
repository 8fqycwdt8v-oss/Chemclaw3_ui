import { expect, test } from '@playwright/test';
import { answered, newSessionId, seedConversations } from './multi.ts';

/** What a touch screen gets in place of keys it does not have. */

test('the drawer names the switcher in words, and the switcher drops its key hints', async ({
  page,
  isMobile,
}) => {
  await seedConversations(page, [
    { id: 'c-a', sessionId: newSessionId(), title: 'Ligand screen', messages: answered('q') },
  ]);
  await page.goto('/c/c-a');
  if (isMobile) {
    await page.getByRole('button', { name: 'Conversations', exact: true }).click();
    await page.getByRole('button', { name: 'Search / switch' }).click();
  } else {
    // A keyboard has ⌘K, which the sidebar names; the wordier button is for touch.
    await expect(page.getByRole('button', { name: 'Search / switch' })).toBeHidden();
    await page.getByRole('button', { name: 'Switch conversation' }).click();
  }
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox')).toBeVisible();
  const keys = dialog.getByText('Esc', { exact: true });
  if (isMobile) await expect(keys).toBeHidden();
  else await expect(keys).toBeVisible();
});
