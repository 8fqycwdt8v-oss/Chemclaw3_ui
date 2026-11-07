import { expect, test } from '@playwright/test';
import {
  FIXTURE,
  ask,
  fixtureState,
  newSessionId,
  openConversation,
  script,
  seedConversations,
  withBackend,
} from './multi.ts';

/**
 * The one per-user event stream (`GET /events`), against the fixture's stub of it in the shapes the
 * pinned contract gives (`stream_ready` first, a cursor on every frame, `session_id` on job
 * frames). The destructive per-conversation stream is switched off by the stub's own behaviour: a
 * completion that arrives here arrives only here, so these specs fail if the page still
 * listens on the per-conversation streams.
 */

// The user stream is the fixture's, not a conversation's: its cursor, its connections and its
// resumes are shared by every page of a run, so the cases go one at a time, on one project.
test.describe.configure({ mode: 'serial' });
test.beforeEach(({ isMobile }) => {
  test.skip(isMobile, 'the desktop run owns the fixture’s one user stream');
});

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

test('a run that ends in a conversation nobody is looking at arrives on the user stream', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(45_000);
  const opened = (await fixtureState(request)).userStreamResumes.length;
  await withBackend(page, ['activity', 'userEvents']);
  const sa = newSessionId();
  const sb = newSessionId();
  // Only the user stream delivers it: `poll` keeps the per-conversation claim and the tracker out.
  await script(request, {
    sessionId: sa,
    turns: [
      {
        durationMs: 600,
        text: 'Started the run',
        jobs: [{ jobId: `calc-${sa.slice(0, 8)}`, runMs: 2_000, via: 'poll' }],
      },
    ],
  });
  await script(request, { sessionId: sb, turns: [{ durationMs: 500 }] });
  await seedConversations(page, [alpha(sa), beta(sb)], alpha(sa).id);
  await page.goto(`/c/${alpha(sa).id}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Started the run',
  );
  await openConversation(page, isMobile, 'Beta');

  // Before the tracker's first read of the run registry (15 s after it sees the run), so it was the
  // stream that said so.
  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 10_000 });
  await expect(
    page
      .getByRole('group', { name: 'What needs attention' })
      .getByRole('button', { name: '1 new result' }),
  ).toBeVisible();
  // The stream was opened fresh, not resumed.
  const connections = (await fixtureState(request)).userStreamResumes.slice(opened);
  expect(connections.length).toBeGreaterThanOrEqual(1);
  expect(connections[0]).toBeNull();
});

test('a stream that drops resumes from the last frame it read, and misses nothing', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(60_000);
  // The fixture keeps every connection ever made, so the case counts from where it begins.
  const before = (await fixtureState(request)).userStreamResumes.length;
  await withBackend(page, ['activity', 'userEvents']);
  const sa = newSessionId();
  const sb = newSessionId();
  const jobId = `calc-${sa.slice(0, 8)}`;
  await script(request, { sessionId: sa, turns: [{ durationMs: 400, text: 'Started the run' }] });
  await script(request, { sessionId: sb, turns: [{ durationMs: 500 }] });
  await seedConversations(page, [alpha(sa), beta(sb)], alpha(sa).id);
  await page.goto(`/c/${alpha(sa).id}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Started the run',
  );
  await openConversation(page, isMobile, 'Beta');

  // Connected, and the first connection started fresh.
  await expect
    .poll(async () => (await fixtureState(request)).userStreamResumes.length)
    .toBe(before + 1);
  expect((await fixtureState(request)).userStreamResumes[before]).toBeNull();

  // The connection is cut and a run ends while the page is away; it reconnects with the cursor of
  // the last frame it read (`stream_ready`'s), and the frame it missed is replayed to it.
  await request.post(`${FIXTURE}/__fixture/user-stream`, {
    data: {
      drop: true,
      emit: [
        { type: 'job_completed', job_id: jobId, session_id: sa, summary: { converged: true } },
      ],
    },
  });
  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 20_000 });
  // The reconnect is recorded when it arrives, which may be a moment after the frame it carried.
  await expect
    .poll(async () => (await fixtureState(request)).userStreamResumes.slice(before).length)
    .toBeGreaterThanOrEqual(2);
  const resumes = (await fixtureState(request)).userStreamResumes.slice(before);
  expect(resumes.at(-1)).toMatch(/^\d+-0$/);
});

test('a service without the user stream is listened to the old way', async ({
  page,
  request,
  isMobile,
}) => {
  test.setTimeout(45_000);
  const before = (await fixtureState(request)).userStreamResumes.length;
  // Only the activity snapshot: `GET /events` is a 404 here, so the page falls back to one stream
  // per conversation, which delivers this run.
  await withBackend(page, ['activity']);
  const sa = newSessionId();
  const sb = newSessionId();
  await script(request, {
    sessionId: sa,
    turns: [
      {
        durationMs: 600,
        text: 'Started the run',
        jobs: [{ jobId: `calc-${sa.slice(0, 8)}`, runMs: 2_000, via: 'events' }],
      },
    ],
  });
  await script(request, { sessionId: sb, turns: [{ durationMs: 500 }] });
  await seedConversations(page, [alpha(sa), beta(sb)], alpha(sa).id);
  await page.goto(`/c/${alpha(sa).id}`);
  await ask(page, 'Alpha question');
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Started the run',
  );
  await openConversation(page, isMobile, 'Beta');
  await expect(page).toHaveTitle(/^\(1 new\) Chemclaw/, { timeout: 20_000 });
  expect((await fixtureState(request)).userStreamResumes).toHaveLength(before);
});
