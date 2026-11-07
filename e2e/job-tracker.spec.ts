import { expect, test } from '@playwright/test';
import { ask, newSessionId, openConversation, script, seedConversations } from './multi.ts';

/**
 * A calculation that finishes in a conversation the person is not looking at is noticed: by the
 * session's event stream when that delivers it, and by the tracker's reads of the run registry when
 * it does not (the stream's claim is shared with the model, so it can be taken).
 */

async function launchThenLeave(
  page: import('@playwright/test').Page,
  request: import('@playwright/test').APIRequestContext,
  isMobile: boolean,
  via: 'events' | 'poll',
  runMs: number,
): Promise<void> {
  const sa = newSessionId();
  const sb = newSessionId();
  const jobId = `calc-${sa.slice(0, 8)}`;
  await script(request, {
    sessionId: sa,
    turns: [{ durationMs: 600, text: 'Started the run', jobs: [{ jobId, runMs, via }] }],
  });
  await script(request, { sessionId: sb, turns: [{ durationMs: 500 }] });
  await seedConversations(
    page,
    [
      { id: `alpha-${sa.slice(0, 6)}`, sessionId: sa, title: 'Alpha' },
      { id: `beta-${sb.slice(0, 6)}`, sessionId: sb, title: 'Beta' },
    ],
    `alpha-${sa.slice(0, 6)}`,
  );
  await page.goto(`/c/alpha-${sa.slice(0, 6)}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Started the run',
  );
  await openConversation(page, isMobile, 'Beta');
}

test('a run that ends through the event stream shows up while another conversation is open', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(45_000);
  await launchThenLeave(page, request, isMobile, 'events', 2_000);

  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 20_000 });
  await expect(
    page
      .getByRole('group', { name: 'What needs attention' })
      .getByRole('button', { name: '1 new result' }),
  ).toBeVisible();
});

test('a run whose ending the stream never delivers is found by the tracker', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(75_000);
  await launchThenLeave(page, request, isMobile, 'poll', 1_000);

  // The first read comes a cadence (15 s) after the tracker sees the run.
  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 50_000 });
  await expect(
    page
      .getByRole('group', { name: 'What needs attention' })
      .getByRole('button', { name: '1 new result' }),
  ).toBeVisible();
});
