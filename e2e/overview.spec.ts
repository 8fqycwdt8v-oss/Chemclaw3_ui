import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { answered, newSessionId, seedConversations } from './multi.ts';

/**
 * The overview, a plan decided from it, and conversations kept open as tabs, in a real browser.
 * `SHOTS` (a folder) also saves screenshots for design review.
 */

const SHOTS = process.env.SHOTS;
const PLAN_SID = newSessionId();

/** A finished answer that ends on a plan waiting for the person's decision. */
const planMessages = (): unknown[] => {
  const [user, assistant] = answered('Plan the base screen', {
    trace: [
      { id: 'ap', at: Date.now() - 11_000, kind: 'approval_request', approval: { prompt: 'Go?' } },
    ],
  }) as [unknown, Record<string, unknown>];
  return [
    user,
    {
      ...assistant,
      latestPlan: ['Screen Cs2CO3 and K3PO4 in 2-MeTHF'],
      latestPlanHash: 'e2e-overview-hash',
      latestPlanScope: ['compute_pka'],
    },
  ];
};

const seed = async (page: import('@playwright/test').Page): Promise<void> => {
  await seedConversations(page, [
    { id: 'c-plan', sessionId: PLAN_SID, title: 'Base screen plan', messages: planMessages() },
    {
      id: 'c-one',
      sessionId: newSessionId(),
      title: 'Amide coupling step 4',
      messages: answered('What worked?'),
    },
    {
      id: 'c-two',
      sessionId: newSessionId(),
      title: 'Solvent question',
      messages: answered('Which solvent?'),
    },
  ]);
};

test('the overview lists conversations, filters them and keeps the page still', async ({
  page,
}, testInfo) => {
  await seed(page);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'Overview', level: 2 })).toBeVisible();
  const chips = page.getByRole('group', { name: 'Show conversations' });
  // The fixture service also lists one conversation shared with this person.
  await expect(chips.getByRole('button', { name: /^All\s*4$/ })).toBeVisible();
  await expect(chips.getByRole('button', { name: /^Mine\s*3$/ })).toBeVisible();
  await expect(chips.getByRole('button', { name: /^Shared with me\s*1$/ })).toBeVisible();
  await expect(chips.getByRole('button', { name: /^Needs you\s*1$/ })).toBeVisible();

  await chips.getByRole('button', { name: /^Needs you/ }).click();
  const list = page.getByRole('region', { name: 'Conversations' });
  await expect(list.getByText('Base screen plan')).toBeVisible();
  await expect(list.getByText('Amide coupling step 4')).toBeHidden();
  await chips.getByRole('button', { name: /^All/ }).click();
  // Let the chips' colour transition finish before axe reads them (see e2e/a11y.spec.ts).
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);

  const scan = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-overview.png` });
});

test('a plan is decided from the overview, bound to the hash shown', async ({ page }, testInfo) => {
  await seed(page);
  const decisions: { url: string; body: unknown }[] = [];
  await page.route('**/api/sessions/*/plan/decision', async (route) => {
    decisions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    await route.fulfill({ status: 204 });
  });
  await page.goto('/overview');

  await page.getByRole('button', { name: 'Review and decide' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Screen Cs2CO3 and K3PO4 in 2-MeTHF')).toBeVisible();
  await expect(dialog.getByText(/compute_pka/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-decide.png` });

  await dialog.getByRole('button', { name: 'Approve plan' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Approve plan' }).click();

  await expect(dialog.getByRole('button', { name: 'Open the conversation' })).toBeVisible();
  expect(decisions).toHaveLength(1);
  expect(decisions[0]?.url).toContain(`/sessions/${PLAN_SID}/plan/decision`);
  expect(decisions[0]?.body).toEqual({ approved: true, plan_hash: 'e2e-overview-hash' });

  // The conversation is offered, not a message into whichever composer exists; it opens it.
  await dialog.getByRole('button', { name: 'Open the conversation' }).click();
  await expect(page).toHaveURL(/\/c\/c-plan$/);
});

test('a question typed on the overview waits in the new conversation’s message box', async ({
  page,
}) => {
  await seed(page);
  await page.goto('/overview');
  await page.getByLabel('Ask a new question').fill('What worked for the Boc deprotection?');
  await page.getByRole('button', { name: /^Start/ }).click();
  await expect(page).toHaveURL(/\/c\/[^/]+$/);
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toHaveValue(
    'What worked for the Boc deprotection?',
  );
  // Not sent.
  await expect(page.getByRole('article', { name: 'Assistant answer' })).toHaveCount(0);
});

test('open conversations sit in a strip and close one by one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the strip is for windows from medium up');
  await seed(page);
  await page.goto('/c/c-one');
  // The visit is kept once sign-in has settled; a second load must not cut that short.
  await page.waitForFunction(() =>
    Object.entries(localStorage).some(
      ([k, v]) => k.startsWith('chemclaw.tabs.') && v.includes('c-one'),
    ),
  );
  await page.goto('/c/c-two');
  const nav = page.getByRole('navigation', { name: 'Open conversations' });
  await expect(nav.getByRole('link')).toHaveCount(2);
  await expect(nav.getByRole('link', { name: /Solvent question/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await nav.getByRole('button', { name: 'Close Solvent question' }).click();
  await expect(page).toHaveURL(/\/c\/c-one$/);
  await expect(nav).toBeHidden();
});
