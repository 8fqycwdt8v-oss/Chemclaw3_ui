import { expect, test } from '@playwright/test';
import { ask, newSessionId, openConversation, script, seedConversations } from './multi.ts';

/**
 * An answer that ends in a conversation the person is not looking at is news, counted once per
 * conversation in the tab title, and read by opening it for a moment — not by the tab becoming
 * visible.
 */
test('an answer finishing elsewhere counts in the title until that conversation is opened', async ({
  page,
  request,
  isMobile,
}) => {
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, {
    sessionId: sa,
    turns: [{ durationMs: 2_500, text: 'Alpha result is ready' }],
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
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  // Leave before it ends.
  await openConversation(page, isMobile, 'Beta');

  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 15_000 });

  // Opening it is not enough on its own; looking at it for a moment is.
  await openConversation(page, isMobile, 'Alpha');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Alpha result is ready',
  );
  await expect(page).not.toHaveTitle(/^\(\d/, { timeout: 5_000 });
});
