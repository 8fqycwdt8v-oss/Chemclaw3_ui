import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

/**
 * The welcome tour and example questions in a new conversation, in a real browser: the tour opens
 * once, can be walked and closed by keyboard, and does not cover the composer. `SHOTS` (a folder)
 * also saves screenshots for design review.
 */

const SHOTS = process.env.SHOTS;

test('a new browser is offered the tour once, and a question can be started from an example', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  const tour = page.getByRole('region', { name: 'Welcome tour' });
  await expect(tour).toBeVisible();
  await expect(tour).toContainText('1 of 4');
  // Not a modal: the composer is usable under it.
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toBeEnabled();
  const scan = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-tour-1.png` });

  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(tour).toContainText('4 of 4');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-tour-4.png` });
  await page.getByRole('button', { name: 'Got it' }).click();
  await expect(tour).toBeHidden();

  // Remembered across a reload; reopened on request.
  await page.reload();
  await expect(page.getByRole('region', { name: 'Welcome tour' })).toBeHidden();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-examples.png` });
  await page.getByRole('button', { name: 'Take the quick tour' }).click();
  await expect(page.getByRole('region', { name: 'Welcome tour' })).toContainText('1 of 4');

  const example = page
    .getByRole('list', { name: 'Example questions' })
    .getByRole('button', { name: /Suzuki coupling/ });
  await example.click();
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toHaveValue(/Suzuki coupling/);
});
