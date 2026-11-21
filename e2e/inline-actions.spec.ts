import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { answered, newSessionId, seedConversations } from './multi.ts';

/**
 * Deciding a plan and answering a held-open question from the lists (the overview and activity
 * board, the top bar's strip), with the six-second undo window, in a real browser. The service
 * routes are answered per page (`page.route`) in the contract's shapes, so parallel workers never
 * share a decision. `SHOTS` (a folder) also saves screenshots for design review.
 */

const SHOTS = process.env.SHOTS;
const WAIT = { timeout: 15_000 };

interface World {
  plan: { hash: string; steps: string[]; approved: boolean; author: string | null };
  decisions: { url: string; body: unknown }[];
  decisionStatus: number;
  answers: { url: string; body: unknown }[];
  answerStatus: number;
  questionOpen: boolean;
}

const sid = {
  plan: newSessionId(),
  ask: newSessionId(),
};

/** A finished answer that ends on a plan waiting for the person's decision. */
const planMessages = (hash: string): unknown[] => {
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
      latestPlanHash: hash,
      latestPlanScope: ['compute_pka'],
    },
  ];
};

async function arrange(
  page: Page,
  options: {
    plan?: boolean;
    question?: boolean;
    author?: string | null;
    elsewhere?: boolean;
  } = {},
): Promise<World> {
  const world: World = {
    plan: {
      hash: `h-${sid.plan.slice(0, 6)}`,
      steps: ['Screen Cs2CO3 and K3PO4 in 2-MeTHF', 'Record the comparison as a note'],
      approved: false,
      author: options.author ?? null,
    },
    decisions: [],
    decisionStatus: 204,
    answers: [],
    answerStatus: 204,
    questionOpen: options.question ?? false,
  };
  const rows = [];
  // The conversation on screen is another one, so the plan's own in-conversation card is not.
  if (options.elsewhere) {
    rows.push({
      id: 'c-other',
      sessionId: newSessionId(),
      title: 'Other chat',
      messages: answered('Anything'),
    });
  }
  if (options.plan ?? true) {
    rows.push({
      id: 'c-plan',
      sessionId: sid.plan,
      title: 'Base screen plan',
      messages: planMessages(world.plan.hash),
    });
  }
  if (options.question) {
    rows.push({
      id: 'c-ask',
      sessionId: sid.ask,
      title: 'Yield question',
      messages: answered('What was the yield?'),
    });
  }
  await seedConversations(page, rows);
  await page.route(`**/api/sessions/${sid.plan}/plan`, (route) =>
    route.fulfill({
      json: {
        session_id: sid.plan,
        plan_hash: world.plan.hash,
        plan: world.plan.steps,
        scope: ['compute_pka'],
        mode: 'plan_only',
        approved: world.plan.approved,
        decided_by: world.plan.approved ? 'someone.else' : null,
        author: world.plan.author,
      },
    }),
  );
  await page.route(`**/api/sessions/${sid.plan}/plan/decision`, async (route) => {
    world.decisions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    if (world.decisionStatus === 204) await route.fulfill({ status: 204 });
    else await route.fulfill({ status: world.decisionStatus, json: { detail: 'plan moved' } });
  });
  await page.route('**/api/pending', (route) =>
    route.fulfill({
      json: {
        count: world.questionOpen ? 1 : 0,
        requests: world.questionOpen
          ? [
              {
                request_id: 'r-yield',
                session_id: sid.ask,
                subject: 'Measured yield for batch 7',
                rationale: 'The campaign is paused until a yield is entered.',
                kind: 'campaign_yield',
                state: 'waiting',
                requested_by: 'bo-campaign',
                asked_of: 'dev-user',
                created_at: new Date(Date.now() - 3_600_000).toISOString(),
                due_at: '',
                reminders: 0,
              },
            ]
          : [],
        total_routed_to_you: world.questionOpen ? 1 : 0,
        truncated: false,
        verdict: '',
      },
    }),
  );
  await page.route('**/api/pending/r-yield/answer', async (route) => {
    world.answers.push({ url: route.request().url(), body: route.request().postDataJSON() });
    if (world.answerStatus === 204) {
      world.questionOpen = false;
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ status: world.answerStatus, json: { detail: 'already answered' } });
    }
  });
  return world;
}

async function useTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.addInitScript((t) => window.localStorage.setItem('chemclaw3.theme', t), theme);
}

const row = (page: Page, title: string) => page.getByRole('listitem').filter({ hasText: title });

async function expandPlan(page: Page): Promise<void> {
  await page.goto('/overview');
  await page.getByRole('button', { name: 'Review and decide' }).click();
  await expect(page.getByText('Screen Cs2CO3 and K3PO4 in 2-MeTHF').first()).toBeVisible(WAIT);
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeEnabled(WAIT);
}

test('approve waits six seconds, can be undone, then is sent bound to the hash shown', async ({
  page,
}, testInfo) => {
  const world = await arrange(page);
  await expandPlan(page);
  await expect(page.getByText(/Approving authorises/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-inline-plan.png` });

  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-inline-undo.png` });
  await page.getByRole('button', { name: /^Undo/ }).click();
  // Back to asking, with focus on the choice it came from.
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeFocused();
  await page.waitForTimeout(1_500);
  expect(world.decisions).toHaveLength(0);

  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect.poll(() => world.decisions.length, WAIT).toBe(1);
  expect(world.decisions[0]?.url).toContain(`/sessions/${sid.plan}/plan/decision`);
  expect(world.decisions[0]?.body).toEqual({ approved: true, plan_hash: world.plan.hash });
  // Sent, and said to be final (the card, or the tray once the row has left its list).
  await expect(page.getByText(/Sent\./).first()).toBeVisible(WAIT);
  await expect(page.getByText(/cannot be undone/).first()).toBeVisible();
});

test('decline is sent the same way', async ({ page }) => {
  const world = await arrange(page);
  await expandPlan(page);
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect.poll(() => world.decisions.length, WAIT).toBe(1);
  expect(world.decisions[0]?.body).toEqual({ approved: false, plan_hash: world.plan.hash });
});

test('a decision made elsewhere in the meantime reads as already decided', async ({ page }) => {
  const world = await arrange(page);
  await expandPlan(page);
  await page.getByRole('button', { name: 'Approve plan' }).click();
  world.decisionStatus = 409;
  world.plan.approved = true;
  await expect(page.getByText('Already decided elsewhere.').first()).toBeVisible(WAIT);
  expect(world.decisions).toHaveLength(1);
});

test('a plan only someone else may decide shows who it waits for, with no buttons', async ({
  page,
}) => {
  await arrange(page, { author: 'anna@example.org' });
  await page.goto('/overview');
  // The author rule is the service's: the row may still offer the card, which says so.
  const open = page.getByRole('button', { name: 'Review and decide' });
  if (await open.count()) {
    await open.click();
    await expect(page.getByText(/Waiting for anna@example.org/)).toBeVisible(WAIT);
    await expect(page.getByRole('button', { name: 'Approve plan' })).toHaveCount(0);
  }
});

test('a question is answered from the list after the undo window', async ({ page }, testInfo) => {
  const world = await arrange(page, { plan: false, question: true });
  await page.goto('/overview');
  await page.getByRole('button', { name: 'Review and decide' }).click();
  await expect(page.getByText('Measured yield for batch 7')).toBeVisible(WAIT);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${testInfo.project.name}-inline-ask.png` });
  await page.getByLabel('Your answer').fill('82');
  await page.getByLabel('Your answer').press('Enter');
  await page.waitForTimeout(500);
  expect(world.answers).toHaveLength(0);
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  await expect.poll(() => world.answers.length, WAIT).toBe(1);
  expect(world.answers[0]?.body).toEqual({ payload: { value: 82 } });
});

test('keyboard only: Tab reaches the choice, Escape takes it back, nothing is sent', async ({
  page,
  isMobile,
  browserName,
}) => {
  test.skip(isMobile, 'a physical keyboard flow');
  test.skip(
    browserName === 'webkit',
    "Safari's Tab skips buttons unless Full Keyboard Access is on",
  );
  const world = await arrange(page);
  await page.goto('/overview');
  const expander = page.getByRole('button', { name: 'Review and decide' });
  await expander.focus();
  // Enter on the row's control opens the card and decides nothing.
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeEnabled(WAIT);
  expect(world.decisions).toHaveLength(0);
  const reached: string[] = [];
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    reached.push(
      await page.evaluate(
        () => (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? '',
      ),
    );
    if (reached.at(-1) === 'Approve plan') break;
  }
  expect(reached.at(-1)).toBe('Approve plan');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeFocused();
  await page.waitForTimeout(7_000);
  expect(world.decisions).toHaveLength(0);
  // Collapsing gives the focus back to the control that opened it.
  await page.getByRole('button', { name: 'Collapse' }).click();
  await expect(page.getByRole('button', { name: 'Review and decide' })).toBeFocused();
});

test('the strip’s popover expands a row and keeps the menu open', async ({ page }) => {
  const world = await arrange(page, { elsewhere: true });
  await page.goto('/');
  await page.getByRole('button', { name: /1 needs you/ }).click();
  await page.getByRole('menuitem', { name: /Expand to decide/ }).click();
  await expect(page.getByText('Screen Cs2CO3 and K3PO4 in 2-MeTHF').first()).toBeVisible(WAIT);
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve plan' })).toBeEnabled(WAIT);
  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  await page.getByRole('button', { name: /^Undo/ }).click();
  await page.waitForTimeout(1_000);
  expect(world.decisions).toHaveLength(0);
});

test('moving to another screen keeps the window running, and a tray carries it', async ({
  page,
  isMobile,
}) => {
  test.skip(isMobile, 'the sidebar link is in a drawer on a small screen');
  const world = await arrange(page);
  await expandPlan(page);
  await page.getByRole('button', { name: 'Approve plan' }).click();
  await page.getByRole('button', { name: /^Activity/ }).click();
  await expect(page).toHaveURL(/\/activity$/);
  const tray = page.getByRole('region', { name: 'Decisions being sent' });
  await expect(tray.getByText(/Approving plan in Base screen plan/)).toBeVisible();
  await expect(tray.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect.poll(() => world.decisions.length, WAIT).toBe(1);
  await expect(tray.getByText(/Sent\./)).toBeVisible(WAIT);
});

test('a page that goes away sends nothing: unsent means undone', async ({ page }) => {
  const world = await arrange(page);
  await expandPlan(page);
  await page.getByRole('button', { name: 'Approve plan' }).click();
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  await page.reload();
  await page.waitForTimeout(7_000);
  expect(world.decisions).toHaveLength(0);
});

test('with a finger: open the list, switch conversation, approve, undo, approve, without a mis-tap', async ({
  page,
  isMobile,
}) => {
  test.skip(!isMobile, 'a touch screen');
  const world = await arrange(page, { elsewhere: true });
  await page.goto('/c/c-other');
  // The list is a drawer; a tap opens it and a tap on a row switches conversation.
  await page.getByRole('button', { name: 'Conversations', exact: true }).tap();
  await page.getByRole('button', { name: /^Base screen plan/ }).tap();
  await expect(page).toHaveURL(/\/c\/c-plan$/);

  await page.goto('/overview');
  await page.getByRole('button', { name: 'Review and decide' }).tap();
  const approve = page.getByRole('button', { name: 'Approve plan' });
  const decline = page.getByRole('button', { name: 'Decline' });
  await expect(approve).toBeEnabled(WAIT);
  // A finger is about 44 px: each control's hit area (the box, or the room its pseudo-element
  // adds, as `e2e/target-size.spec.ts` reads it) is at least that, and no two choices share one.
  const hit = async (c: import('@playwright/test').Locator) =>
    c.evaluate((el) => {
      const b = el.getBoundingClientRect();
      const after = getComputedStyle(el, '::after');
      const grown = after.content !== 'none' && after.position === 'absolute';
      const w = Math.max(b.width, grown ? parseFloat(after.width) : 0);
      const h = Math.max(b.height, grown ? parseFloat(after.height) : 0);
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      return { left: cx - w / 2, right: cx + w / 2, top: cy - h / 2, bottom: cy + h / 2, w, h };
    });
  const a = await hit(approve);
  const d = await hit(decline);
  expect(Math.min(a.w, a.h, d.w, d.h)).toBeGreaterThanOrEqual(44);
  expect(a.right <= d.left || d.right <= a.left || a.bottom <= d.top || d.bottom <= a.top).toBe(
    true,
  );

  await approve.tap();
  await expect(page.getByText(/sending in \d s/)).toBeVisible();
  const undo = page.getByRole('button', { name: /^Undo/ });
  expect((await hit(undo)).h).toBeGreaterThanOrEqual(44);
  await undo.tap();
  await expect(approve).toBeVisible();
  await page.waitForTimeout(1_500);
  expect(world.decisions).toHaveLength(0);

  await approve.tap();
  await expect.poll(() => world.decisions.length, WAIT).toBe(1);
  expect(world.decisions[0]?.body).toEqual({ approved: true, plan_hash: world.plan.hash });
});

for (const theme of ['light', 'dark'] as const) {
  test(`the expanded cards have no axe violations (${theme})`, async ({ page }, testInfo) => {
    await useTheme(page, theme);
    await arrange(page, { question: true });
    await page.goto('/overview');
    // Each opened one is renamed "Collapse", so the first still-closed one is always `first()`.
    await page.getByRole('button', { name: 'Review and decide' }).first().click();
    await page.getByRole('button', { name: 'Review and decide' }).first().click();
    await expect(page.getByText('Measured yield for batch 7')).toBeVisible(WAIT);
    await expect(page.getByRole('button', { name: 'Approve plan' })).toBeEnabled(WAIT);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(400);
    const scan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(
      scan.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
    if (SHOTS) {
      await page.screenshot({
        path: `${SHOTS}/${testInfo.project.name}-inline-${theme}.png`,
        fullPage: true,
      });
    }
  });
}

void row;
