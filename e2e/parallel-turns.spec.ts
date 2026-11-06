import { expect, test } from '@playwright/test';
import {
  ask,
  fixtureState,
  newSessionId,
  openConversation,
  script,
  seedConversations,
} from './multi.ts';

/**
 * Several conversations answering at once, against the scripted fixture (`e2e/fixture-multi.ts`).
 * Conversations are opened from the sidebar, never by URL: a page load would end the very turns
 * under test.
 */

const alpha = (sessionId: string) => ({
  id: `alpha-${sessionId.slice(0, 6)}`,
  sessionId,
  title: 'Alpha',
});
const beta = (sessionId: string) => ({
  id: `beta-${sessionId.slice(0, 6)}`,
  sessionId,
  title: 'Beta',
});

test('two conversations answer at once, and stopping one leaves the other running', async ({
  page,
  request,
  isMobile,
}) => {
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, {
    sessionId: sa,
    turns: [{ durationMs: 5_000, text: 'Alpha result is ready' }],
  });
  await script(request, {
    sessionId: sb,
    turns: [{ durationMs: 30_000, text: 'Beta result is ready' }],
  });
  const a = alpha(sa);
  const b = beta(sb);
  await seedConversations(page, [a, b]);
  await page.goto(`/c/${a.id}`);

  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  // Beta is free to send while Alpha answers.
  await openConversation(page, isMobile, 'Beta');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await ask(page, 'Beta question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await expect(page.getByText('2 of 4 answers')).toBeVisible();

  // Stop Beta: Alpha is untouched and finishes.
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await openConversation(page, isMobile, 'Alpha');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Alpha result is ready',
    { timeout: 15_000 },
  );

  const state = await fixtureState(request);
  const stops = (sid: string) => state.scripts.find((s) => s.sessionId === sid)?.stops;
  expect(stops(sb)?.immediate).toBe(1);
  expect(stops(sa)?.immediate).toBe(0);
});

test('a message the user cap turns away waits for a free slot and then goes out by itself', async ({
  page,
  request,
  isMobile,
}) => {
  const group = `cap-${newSessionId()}`;
  const sa = newSessionId();
  const sb = newSessionId();
  // The service allows one at a time here, below this browser's own limit of four, so the refusal
  // is the service's 429 rather than the browser's count.
  await script(request, {
    sessionId: sa,
    group,
    limit: 1,
    turns: [{ durationMs: 3_000, text: 'Alpha first' }],
  });
  await script(request, {
    sessionId: sb,
    group,
    limit: 1,
    turns: [{ durationMs: 500, text: 'Beta second' }],
  });
  const a = alpha(sa);
  const b = beta(sb);
  await seedConversations(page, [a, b]);
  await page.goto(`/c/${a.id}`);

  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await openConversation(page, isMobile, 'Beta');
  await ask(page, 'Beta question');
  await expect(page.getByText(/Waiting for a free slot/).first()).toBeVisible();
  // Held, not failed: no alert. The question is on screen as a pending bubble, not as a sent one.
  await expect(page.getByRole('alert')).toHaveCount(0);
  const pending = page.getByRole('group', { name: 'Message waiting to be sent' });
  await expect(pending).toContainText('Beta question');
  await expect(page.getByRole('button', { name: /^\d of \d+ answers running/ })).toBeVisible();

  // Alpha ends; Beta's message is sent without another press and answered.
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Beta second',
    { timeout: 20_000 },
  );
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await expect(pending).toHaveCount(0);
});

test('a held message can be cancelled back into the box', async ({ page, request, isMobile }) => {
  const group = `cap-${newSessionId()}`;
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, group, limit: 1, turns: [{ durationMs: 20_000 }] });
  await script(request, { sessionId: sb, group, limit: 1, turns: [{ durationMs: 500 }] });
  const a = alpha(sa);
  const b = beta(sb);
  await seedConversations(page, [a, b]);
  await page.goto(`/c/${a.id}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await openConversation(page, isMobile, 'Beta');
  await ask(page, 'Words I changed my mind about');
  await expect(page.getByText(/Waiting for a free slot/).first()).toBeVisible();
  const pending = page.getByRole('group', { name: 'Message waiting to be sent' });
  await expect(pending).toContainText('Words I changed my mind about');

  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  // The live region still holds the sentence it announced; the composer's note and button are gone.
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toHaveValue(
    'Words I changed my mind about',
  );
  // Leave Alpha's long turn stopped so it does not outlive the test.
  await openConversation(page, isMobile, 'Alpha');
  await page.getByRole('button', { name: 'Stop' }).click();
});

test('a held message that a reload finds is back in the box, not lost and not sent', async ({
  page,
  request,
  isMobile,
}) => {
  const group = `cap-${newSessionId()}`;
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, { sessionId: sa, group, limit: 1, turns: [{ durationMs: 20_000 }] });
  await script(request, { sessionId: sb, group, limit: 1, turns: [{ durationMs: 500 }] });
  const a = alpha(sa);
  const b = beta(sb);
  await seedConversations(page, [a, b]);
  await page.goto(`/c/${a.id}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await openConversation(page, isMobile, 'Beta');
  await ask(page, 'Held across a reload');
  await expect(page.getByRole('group', { name: 'Message waiting to be sent' })).toBeVisible();

  await page.reload();
  // The words are in the box to send again; nothing waits and nothing was sent in their name.
  await expect(page.getByPlaceholder(/Ask about a reaction/)).toHaveValue('Held across a reload');
  await expect(page.getByRole('group', { name: 'Message waiting to be sent' })).toHaveCount(0);
  await expect(page.locator('#transcript').getByText('Held across a reload')).toHaveCount(0);
});

test('reloading with two answers running recovers both', async ({ page, request, isMobile }) => {
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, {
    sessionId: sa,
    turns: [{ durationMs: 9_000, text: 'Alpha survived the reload' }],
  });
  await script(request, {
    sessionId: sb,
    turns: [{ durationMs: 9_000, text: 'Beta survived the reload' }],
  });
  const a = alpha(sa);
  const b = beta(sb);
  await seedConversations(page, [a, b]);
  await page.goto(`/c/${a.id}`);

  await ask(page, 'Alpha question');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
  await openConversation(page, isMobile, 'Beta');
  await ask(page, 'Beta question');
  await expect(page.getByText('2 of 4 answers')).toBeVisible();
  // Both turns have started streaming, so each page knows its turn's id: a reload before the
  // response headers arrive has nothing to reattach to, which is a different case.
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Beta',
  );

  await page.reload();

  // Both turns were asked to stop at unload (deferred), and both pages' reattaches cancelled it.
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Beta survived the reload',
    { timeout: 20_000 },
  );
  await openConversation(page, isMobile, 'Alpha');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Alpha survived the reload',
    { timeout: 20_000 },
  );

  const state = await fixtureState(request);
  for (const sid of [sa, sb]) {
    const run = state.scripts.find((s) => s.sessionId === sid);
    expect(run?.stops.deferred, sid).toBe(1);
    expect(run?.stops.immediate, sid).toBe(0);
    // Reattached through the turn stream, which is what cancels the deferred stop; polling the
    // transcript alone would have let it take effect.
    expect(run?.stops.reattached, sid).toBeGreaterThanOrEqual(1);
  }
});
