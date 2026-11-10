import { expect, test } from '@playwright/test';
import { FIXTURE, fixtureState, newSessionId, script } from './multi.ts';

/**
 * The scripted fixture itself (`e2e/fixture-multi.ts`), driven over HTTP. Every multi-conversation
 * spec stands on these behaviours, so they are pinned here once rather than rediscovered through a
 * failing browser test.
 */

const post = (sessionId: string, message = 'hello') =>
  fetch(`${FIXTURE}/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, dry_run: false, exhibit_refs: [] }),
  });

test('every new session has its own id', async ({ request }) => {
  const a = (await (await request.post(`${FIXTURE}/sessions`)).json()) as { session_id: string };
  const b = (await (await request.post(`${FIXTURE}/sessions`)).json()) as { session_id: string };
  expect(a.session_id).toMatch(/^[0-9a-f]{32}$/);
  expect(b.session_id).not.toBe(a.session_id);
});

test('a group of sessions shares a cap, and the next turn gets the per-user 429', async ({
  request,
}) => {
  const group = `cap-${newSessionId()}`;
  const ids = Array.from({ length: 5 }, newSessionId);
  for (const sessionId of ids) {
    await script(request, { sessionId, group, limit: 4, turns: [{ durationMs: 3_000 }] });
  }
  // Responses resolve at their headers, so the four turns are still running when the fifth asks.
  const running = await Promise.all(ids.slice(0, 4).map((id) => post(id)));
  expect(running.map((r) => r.status)).toEqual([200, 200, 200, 200]);
  const state = await fixtureState(request);
  expect(state.groups.find((g) => g.name === group)?.active).toHaveLength(4);

  const refused = await post(ids[4] as string);
  expect(refused.status).toBe(429);
  expect(refused.headers.get('retry-after')).toBe('1');
  expect(await refused.json()).toEqual({ detail: 'too many concurrent turns for this user' });

  for (const r of running) await r.body?.cancel();
});

test('a job ends through the session stream and through GET /jobs/{id}', async ({ request }) => {
  const sessionId = newSessionId();
  const jobId = `calc-${sessionId.slice(0, 6)}`;
  await script(request, {
    sessionId,
    turns: [{ durationMs: 200, jobs: [{ jobId, runMs: 700, via: 'both' }] }],
  });

  const turn = await post(sessionId);
  expect(await turn.text()).toContain('event: job_started');

  const status = async (): Promise<string> =>
    ((await (await request.get(`${FIXTURE}/jobs/${jobId}`)).json()) as { status: string }).status;
  expect(await status()).toBe('running');
  await expect.poll(status).toBe('completed');

  // The stream is a claim: an ending nobody was listening for waits for the first reader.
  const abort = new AbortController();
  const stream = await fetch(`${FIXTURE}/sessions/${sessionId}/events`, { signal: abort.signal });
  const first = await stream.body?.getReader().read();
  abort.abort();
  expect(new TextDecoder().decode(first?.value)).toContain('event: job_completed');
});

test('the new-backend stubs answer only for a request that switches them on', async ({
  request,
}) => {
  const off = await request.get(`${FIXTURE}/activity`);
  expect(off.status()).toBe(404);
  const on = await request.get(`${FIXTURE}/activity`, {
    headers: { 'x-fixture-backend': 'activity' },
  });
  expect(on.status()).toBe(200);
  // The shape the pinned contract gives it: the service's clock, jobs nested under a session.
  expect(await on.json()).toMatchObject({
    since: expect.any(String),
    generated_at: expect.any(String),
    sessions: expect.any(Array),
  });
  // And the other spec's service is unchanged.
  expect((await request.get(`${FIXTURE}/activity`)).status()).toBe(404);
});
