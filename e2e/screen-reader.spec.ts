import { expect, test } from '@playwright/test';
import { answered, asking, newSessionId, openSidebar, script, seedConversations } from './multi.ts';

/**
 * What a screen reader is given for the multi-project sidebar and the quick switcher.
 *
 * Playwright reads the same accessibility tree VoiceOver is given (role, accessible name,
 * `aria-activedescendant`), so a row that names its state, and a combobox that points at the
 * highlighted option, are proved here; how VoiceOver speaks them is not.
 */
test('each sidebar row names its state, and the quick switcher names itself and its highlighted option', async ({
  page,
  request,
  isMobile,
}) => {
  const sids = [newSessionId(), newSessionId(), newSessionId()] as [string, string, string];
  await script(request, {
    sessionId: sids[0],
    turns: [{ durationMs: 20_000, text: 'Slow answer' }],
  });
  await seedConversations(page, [
    { id: 'c-run', sessionId: sids[0], title: 'Go' },
    {
      id: 'c-asks',
      sessionId: sids[1],
      title: 'Asks one',
      viewedAgoMs: 0,
      messages: answered('q', { trace: [asking()] }),
    },
    {
      id: 'c-ready',
      sessionId: sids[2],
      title: 'Ready one',
      viewedAgoMs: 3_600_000,
      messages: answered('q2'),
    },
  ]);
  await page.goto('/c/c-run');
  await page.getByPlaceholder(/Ask about a reaction/).fill('Go');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // Look at another conversation so the first is a row, not the one in front.
  await openSidebar(page, isMobile);
  await page.getByRole('button', { name: /^Asks one/ }).click();
  await openSidebar(page, isMobile);

  const names: Record<string, string> = {};
  for (const [title, state] of [
    ['Go', /Answering/],
    ['Asks one', /Needs you|needs you|Asks a question/],
    ['Ready one', /Answer ready/],
  ] as const) {
    const row = page.getByRole('button', { name: new RegExp(`^${title}`) }).first();
    await expect(row).toBeVisible();
    names[title] = ((await row.evaluate((el) => (el as HTMLElement).innerText)) as string).replace(
      /\s+/g,
      ' ',
    );
    await expect(row).toHaveAccessibleName(state);
  }

  // The switcher: a dialog with a name, a combobox, a listbox, and the highlighted option.
  if (isMobile) {
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Switch conversation' }).click();
  } else {
    await page.keyboard.press('ControlOrMeta+k');
  }
  const dialog = page.getByRole('dialog', { name: 'Switch conversation' });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole('combobox');
  await expect(dialog.getByRole('listbox')).toBeVisible();
  // The caret stays in the input; the highlighted option is named by `aria-activedescendant`.
  const first = await input.getAttribute('aria-activedescendant');
  expect(first).toBeTruthy();
  await expect(page.locator(`[id="${first}"]`)).toHaveAccessibleName(/New conversation/);
  await page.keyboard.press('ArrowDown');
  const second = await input.getAttribute('aria-activedescendant');
  expect(second).not.toBe(first);
  const highlighted = page.locator(`[id="${second}"]`);
  await expect(highlighted).toHaveAttribute('aria-selected', 'true');
  await expect(highlighted).toHaveAccessibleName(/Asks one.*Needs you/s);
});
