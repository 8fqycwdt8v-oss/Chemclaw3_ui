import { expect, test } from '@playwright/test';
import {
  answered,
  asking,
  fixtureState,
  newSessionId,
  openSidebar,
  script,
  seedConversations,
} from './multi.ts';

/**
 * The quick switcher and the list keys, against the scripted fixture. Everything is driven from the
 * keyboard: the point is not leaving it, and not leaving the composer.
 */

const composer = (page: import('@playwright/test').Page) =>
  page.getByPlaceholder(/Ask about a reaction/);

/** Enter sends on a keyboard; on a touch device Enter is a new line, so the button is the way. */
async function send(page: import('@playwright/test').Page, isMobile: boolean, text: string) {
  await composer(page).fill(text);
  if (isMobile) await page.getByRole('button', { name: 'Send', exact: true }).click();
  else await composer(page).press('Enter');
}

test('fire and forget: send in one, Mod+K, type the other, Enter, send there', async ({
  page,
  request,
  isMobile,
}) => {
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, turns: [{ durationMs: 6_000, text: 'Alpha is ready' }] });
  await script(request, { sessionId: sb, turns: [{ durationMs: 6_000, text: 'Beta is ready' }] });
  await seedConversations(page, [
    { id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' },
    { id: `beta-${sb.slice(0, 6)}`, sessionId: sb, title: 'Beta' },
  ]);
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);

  await send(page, isMobile, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  // The caret is still in the composer on a keyboard: the chord works from there.
  await page.keyboard.press('ControlOrMeta+k');
  const switcher = page.getByRole('dialog', { name: 'Switch conversation' });
  await expect(switcher).toBeVisible();
  await expect(page.getByRole('combobox')).toBeFocused();
  await page.keyboard.type('Beta');
  await expect(switcher.getByRole('option').first()).toContainText('Beta');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/c/beta-${sb.slice(0, 6)}`));
  await expect(switcher).toBeHidden();

  // And the words go to the other conversation's composer without a click.
  await expect(composer(page)).toBeFocused();
  await send(page, isMobile, 'Beta question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await expect
    .poll(
      async () =>
        (await fixtureState(request)).scripts.filter(
          (s) => [sa, sb].includes(s.sessionId) && s.running,
        ).length,
    )
    .toBe(2);

  // The first one's row shows it is answering.
  await openSidebar(page, isMobile);
  await expect(page.getByRole('button', { name: /^Alpha/ })).toContainText('Answering');
});

test('Mod+K then Enter starts a new conversation, as before', async ({ page }) => {
  const sa = newSessionId();
  await seedConversations(page, [{ id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' }]);
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  await page.getByRole('heading', { name: 'Chemclaw', level: 1 }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('option').first()).toContainText('New conversation');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/c\/(?!alpha)/);
});

test('the switcher filters by state and Escape closes it', async ({ page }) => {
  const sids = [newSessionId(), newSessionId()];
  await seedConversations(page, [
    { id: 'c-plain', sessionId: sids[0] as string, title: 'Plain one', messages: answered('q') },
    {
      id: 'c-asks',
      sessionId: sids[1] as string,
      title: 'Asks one',
      messages: answered('q', { trace: [asking()] }),
    },
  ]);
  await page.goto('/c/c-plain');
  await page.getByRole('heading', { name: 'Chemclaw', level: 1 }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('combobox')).toBeFocused();
  // The filter needs its prefix: a plain word searches titles.
  await page.keyboard.type('is:needs');
  const options = page.getByRole('option');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText('Asks one');
  await expect(options.first()).toContainText('Needs you');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Switch conversation' })).toBeHidden();
});

test('Alt+Shift+Down jumps to what needs you, Alt+Down walks the list', async ({ page }) => {
  const sids = [newSessionId(), newSessionId(), newSessionId()];
  await seedConversations(page, [
    { id: 'c-a', sessionId: sids[0] as string, title: 'First one' },
    { id: 'c-b', sessionId: sids[1] as string, title: 'Second one' },
    {
      id: 'c-asks',
      sessionId: sids[2] as string,
      title: 'Asks one',
      messages: answered('q', { trace: [asking()] }),
    },
  ]);
  await page.goto('/c/c-a');
  await page.getByRole('heading', { name: 'Chemclaw', level: 1 }).click();

  // The list: what needs you leads, then the rest newest first — Asks one, First one, Second one.
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page).toHaveURL(/\/c\/c-b$/);
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page).toHaveURL(/\/c\/c-a$/);

  // And straight to what needs you; with nothing else waiting the key stays put.
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect(page).toHaveURL(/\/c\/c-asks/);
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect(page).toHaveURL(/\/c\/c-asks/);
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await expect(page).toHaveURL(/\/c\/c-asks/);
});

test('Mod+. stops this conversation’s answer', async ({ page, request, isMobile }) => {
  const sid = newSessionId();
  await script(request, { sessionId: sid, turns: [{ durationMs: 30_000 }] });
  await seedConversations(page, [{ id: 'c-a', sessionId: sid, title: 'First one' }]);
  await page.goto('/c/c-a');
  await send(page, isMobile, 'A long one');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.getByRole('heading', { name: 'Chemclaw', level: 1 }).click();
  await page.keyboard.press('ControlOrMeta+.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect
    .poll(
      async () =>
        (await fixtureState(request)).scripts.find((s) => s.sessionId === sid)?.stops.immediate,
    )
    .toBe(1);
});

test('Mod+. stops the answer from the composer, where the cursor is while it runs', async ({
  page,
  request,
  isMobile,
}) => {
  test.skip(isMobile, 'a chord needs a keyboard');
  const sid = newSessionId();
  await script(request, { sessionId: sid, turns: [{ durationMs: 30_000 }] });
  await seedConversations(page, [{ id: 'c-a', sessionId: sid, title: 'First one' }]);
  await page.goto('/c/c-a');
  await send(page, isMobile, 'A long one');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await composer(page).focus();
  await page.keyboard.press('ControlOrMeta+.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
});

test.describe('closing the switcher puts focus back', () => {
  const seed = async (page: import('@playwright/test').Page) => {
    const sa = newSessionId();
    await seedConversations(page, [{ id: 'c-a', sessionId: sa, title: 'Alpha' }]);
    await page.goto('/c/c-a');
    await expect(composer(page)).toBeVisible();
  };

  test('from the composer, with Escape', async ({ page }) => {
    await seed(page);
    await composer(page).focus();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Switch conversation' })).toBeHidden();
    await expect(composer(page)).toBeFocused();
  });

  test('from the top-bar button, with a click outside', async ({ page }) => {
    await seed(page);
    const button = page.getByRole('button', { name: 'Switch conversation' });
    await button.click();
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.mouse.click(5, 5);
    await expect(page.getByRole('dialog', { name: 'Switch conversation' })).toBeHidden();
    await expect(button).toBeFocused();
  });

  test('from the sidebar chip, with Escape', async ({ page, isMobile }) => {
    test.skip(isMobile, 'the key chip is for a keyboard; a phone has the top-bar button');
    await seed(page);
    const chip = page.getByRole('button', { name: /to open the quick switcher/ });
    await chip.click();
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(chip).toBeFocused();
  });
});
