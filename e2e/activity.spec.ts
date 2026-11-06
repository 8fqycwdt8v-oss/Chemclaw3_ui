import { expect, test } from '@playwright/test';
import {
  answered,
  ask,
  asking,
  newSessionId,
  openSidebar,
  routeNewBackend,
  script,
  seedConversations,
  switchBackend,
} from './multi.ts';

/**
 * The activity board: opened from the sidebar while an answer runs, it shows that answer live, and
 * every item is a way into its conversation.
 */

test('the board shows what runs, what needs you and what finished, and each item opens its conversation', async ({
  page,
  request,
  isMobile,
}) => {
  const sids = [newSessionId(), newSessionId(), newSessionId()];
  await script(request, { sessionId: sids[0] as string, turns: [{ durationMs: 30_000 }] });
  await seedConversations(page, [
    { id: 'c-run', sessionId: sids[0] as string, title: 'Ligand screen' },
    {
      id: 'c-asks',
      sessionId: sids[1] as string,
      title: 'Solvent question',
      messages: answered('q', { trace: [asking()] }),
    },
    {
      id: 'c-new',
      sessionId: sids[2] as string,
      title: 'Base screen',
      viewedAgoMs: 120_000,
      messages: answered('q'),
    },
  ]);
  await page.goto('/c/c-run');
  await ask(page, 'Run the screen');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  // Through the sidebar link, which carries the count of what is running.
  await openSidebar(page, isMobile);
  const link = page.getByRole('button', { name: /^Activity/ });
  await expect(link.getByLabel('1 running')).toBeVisible();
  await link.click();

  await expect(page).toHaveURL(/\/activity$/);
  await expect(page.getByRole('heading', { name: 'Activity', level: 2 })).toBeVisible();
  // Triage: what needs you is one list across the page, then what finished unseen, then the card.
  const needs = page.getByRole('region', { name: 'Needs you' });
  const away = page.getByRole('region', { name: 'Finished while you were away' });
  const board = page.getByRole('region', { name: 'All conversations' });
  await expect(needs.getByRole('link', { name: /^Solvent question/ })).toBeVisible();
  await expect(away.getByRole('link', { name: /^Base screen/ })).toBeVisible();
  await expect(board.getByRole('heading', { name: /Running/ })).toBeVisible();
  await expect(board.getByRole('link', { name: /^Run the screen/ })).toContainText('Answering');
  // One event, one place: the card does not list what the sections above already do.
  await expect(board.getByRole('link', { name: /^Solvent question/ })).toHaveCount(0);
  await expect(page.getByText(/This browser only/)).toBeVisible();

  // The answer is still running (no reload): open it from the board.
  await needs.getByRole('link', { name: /^Solvent question/ }).click();
  await expect(page).toHaveURL(/\/c\/c-asks$/);
  await expect(
    page.getByRole('heading', { name: /Which solvent|Conversation/ }).first(),
  ).toBeVisible();
});

test('with nothing going on the board is calm', async ({ page }) => {
  await page.goto('/activity');
  await expect(page.getByText(/All quiet/)).toBeVisible();
  // A way forward, not a second way of saying nothing.
  await expect(
    page.getByRole('main').getByRole('button', { name: 'New conversation' }),
  ).toBeVisible();
});

test('cards sit side by side on a desktop and stack on a phone', async ({
  page,
  request,
  isMobile,
}) => {
  await switchBackend(request, { projects: true, rename: true });
  const stamp = Date.now().toString(36);
  const made = await Promise.all(
    ['Suzuki', 'Buchwald'].map(async (name) => {
      const res = await request.post('http://127.0.0.1:4322/projects', {
        data: { name: `${name} ${stamp}`, color: 'teal' },
      });
      return (await res.json()) as { id: string; name: string };
    }),
  );
  const sids = [newSessionId(), newSessionId()];
  await seedConversations(page, [
    {
      id: 'c-1',
      sessionId: sids[0] as string,
      title: 'One',
      messages: answered('q'),
      projectId: made[0]?.id as string,
    },
    {
      id: 'c-2',
      sessionId: sids[1] as string,
      title: 'Two',
      messages: answered('q'),
      projectId: made[1]?.id as string,
    },
  ]);
  await routeNewBackend(page, request);
  await page.goto('/activity');
  const first = page.getByRole('region', { name: made[0]?.name as string });
  const second = page.getByRole('region', { name: made[1]?.name as string });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
  const [a, b] = [await first.boundingBox(), await second.boundingBox()];
  if (isMobile) {
    expect(b?.y ?? 0).toBeGreaterThan((a?.y ?? 0) + (a?.height ?? 0) - 1);
    expect(a?.width ?? 0).toBeGreaterThan((page.viewportSize()?.width ?? 1) * 0.8);
  } else {
    expect(Math.abs((b?.y ?? 0) - (a?.y ?? 0))).toBeLessThan(2);
  }
});
