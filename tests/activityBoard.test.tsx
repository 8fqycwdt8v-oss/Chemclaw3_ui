/**
 * The activity board: the lanes, the project cards, what the snapshot adds, and that every item is
 * a link.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, waitFor, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ActivityBoard } from '../src/components/ActivityBoard.tsx';
import { boardModel, boardTotals, startOfDay } from '../src/state/activityBoard.ts';
import {
  refreshActivity,
  resetActivitySync,
  useActivitySnapshot,
} from '../src/state/activitySync.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import { resetProjects, useProjects } from '../src/state/projects.ts';
import { resetActivityProbe, type Activity } from '../src/api/activity.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import type { AssistantMessage, Conversation, LiveTurn } from '../src/state/types.ts';
import { keys, queryClient } from '../src/api/queryClient.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const now = Date.now();

const assistant = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: now - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'The yield is 82 %.',
  confidence: null,
  unsupportedClaims: [],
  reviewRequired: false,
  verifiedBy: null,
  degradedConnectors: [],
  partialReason: null,
  queued: false,
  trace: [],
  latestPlan: null,
  latestPlanHash: null,
  latestPlanScope: null,
  endedAt: now - 5_000,
  error: null,
  ...over,
});

const conv = (id: string, title: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'local',
  title,
  createdAt: 0,
  updatedAt: now - 5_000,
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [{ id: 'u1', role: 'user', text: 'q', at: now - 10_000 }, assistant()],
  contextLost: false,
  ...over,
});

const live = (id: string): LiveTurn => ({
  conversationId: id,
  messageId: 'a1',
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt: now - 3_000,
});

const seed = (list: Conversation[], turns: Record<string, LiveTurn> = {}): void => {
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: null,
    turns,
    heldSends: {},
    jobFeed: [],
  });
};

const asking = (): Conversation['messages'] => [
  { id: 'u1', role: 'user', text: 'q', at: now - 10_000 },
  assistant({
    trace: [
      { id: 'q', at: now - 6_000, kind: 'question', question: { question: 'Which?', options: [] } },
    ],
  }),
];

const projects = [
  { id: 'p1', name: 'Suzuki', color: 'teal' as const, archived: false },
  { id: 'p2', name: 'Buchwald', color: 'rose' as const, archived: false },
];

beforeEach(() => {
  cleanup();
  resetProjects();
  resetActivityProbe();
  useActivitySnapshot.setState({ result: null, at: 0 });
  useKnownJobs.getState().clear();
  seed([]);
});
afterEach(cleanup);

describe('the board model', () => {
  it('puts each conversation in one place: needs you across projects, or a lane of its card', () => {
    seed(
      [
        conv('a', 'Asks', { projectId: 'p1', messages: asking() }),
        conv('r', 'Running', { projectId: 'p1' }),
        conv('f', 'Failed turn', {
          projectId: 'p2',
          lastViewedAt: now - 60_000,
          messages: [
            { id: 'u', role: 'user', text: 'q', at: now - 10_000 },
            assistant({ status: 'error', error: { kind: 'capacity', message: 'Shed.' } }),
          ],
        }),
        conv('d', 'Done today', { lastViewedAt: now - 60_000 }),
        conv('old', 'Done last week', {
          messages: [
            { id: 'u', role: 'user', text: 'q', at: now - 9e8 },
            assistant({ endedAt: now - 8e8 }),
          ],
        }),
      ],
      { r: live('r') },
    );
    const model = boardModel(useChatStore.getState(), projects, null, now);
    // What needs the person is one list across every project, a failure counted with it.
    expect(model.needs.map((i) => [i.id, i.project?.name])).toEqual([
      ['a', 'Suzuki'],
      ['f', 'Buchwald'],
    ]);
    // Cards hold only what is running and what finished already seen, so a project whose only
    // item is a failure has no card of its own: the strip above lists it.
    expect(model.cards.map((c) => c.name)).toEqual(['Suzuki']);
    const cards = model.cards;
    expect(cards[0]?.lanes.running.map((i) => i.id)).toEqual(['r']);
    expect(model.away.map((i) => i.id)).toEqual(['d']);
    expect(model.away[0]).toMatchObject({ unread: true, summary: 'The yield is 82 %.' });
    expect(boardTotals(model)).toEqual({ needs: 2, running: 1, fresh: 1, finished: 0 });
    expect(startOfDay(now)).toBeLessThanOrEqual(now);
  });

  it('is one card for everything while the service has no projects', () => {
    seed([conv('a', 'Asks', { messages: asking() })]);
    const model = boardModel(useChatStore.getState(), null, null, now);
    expect(model.needs.map((i) => i.id)).toEqual(['a']);
  });

  it('orders the project cards by urgency, not by the service’s order', () => {
    seed(
      [
        conv('q', 'Question', { projectId: 'p2', messages: asking() }),
        conv('r', 'Running', { projectId: 'p1' }),
        conv('r2', 'Running too', { projectId: 'p2' }),
      ],
      { r: live('r'), r2: live('r2') },
    );
    const model = boardModel(useChatStore.getState(), projects, null, now);
    // Buchwald (p2) has a question waiting, so it leads although Suzuki is listed first.
    expect(model.cards.map((c) => c.name)).toEqual(['Buchwald', 'Suzuki']);
  });

  it('counts an interrupted answer and a failure with what needs you, as the sidebar does', () => {
    seed([
      conv('i', 'Cut off', {
        lastViewedAt: now - 60_000,
        messages: [
          { id: 'u', role: 'user', text: 'q', at: now - 10_000 },
          assistant({ status: 'aborted', interruptedByReload: true }),
        ],
      }),
    ]);
    const model = boardModel(useChatStore.getState(), null, null, now);
    expect(model.needs.map((i) => [i.id, i.status.state])).toEqual([['i', 'interrupted']]);
  });

  it('shows unread results before ones already seen', () => {
    seed([
      conv('seen', 'Seen'),
      conv('new', 'New', { lastViewedAt: now - 60_000, lastActivityAt: now - 5_000 }),
    ]);
    const model = boardModel(useChatStore.getState(), null, null, now);
    // Unread results are the "while you were away" strip; the card keeps what was already seen.
    expect(model.away.map((i) => i.id)).toEqual(['new']);
    expect(model.cards[0]?.lanes.finished.map((i) => i.id)).toEqual(['seen']);
  });

  it('adds a turn running in another tab, and the runs the snapshot lists, from the snapshot', () => {
    seed([conv('a', 'Elsewhere'), conv('b', 'With a run')]);
    const activity: Activity = {
      sessions: [
        {
          sessionId: 'a'.padEnd(32, '0'),
          turnRunning: true,
          jobsRunning: 0,
          awaiting: 0,
          queued: 0,
        },
      ],
      jobs: [
        {
          jobId: 'j1',
          sessionId: 'b'.padEnd(32, '0'),
          kind: 'xtb optimisation',
          planStep: 'Optimise geometry',
          startedAt: now - 60_000,
          running: true,
        },
      ],
      generatedAt: null,
    };
    const running =
      boardModel(useChatStore.getState(), null, activity, now).cards[0]?.lanes.running ?? [];
    expect(running.map((i) => [i.id, i.elsewhere, i.runs.length])).toEqual([
      ['a', true, 0],
      ['b', false, 1],
    ]);
  });
});

describe('the board', () => {
  const serve = (state: 'absent' | 'ok') => {
    const stub = stubFetch(() =>
      state === 'absent'
        ? new Response('{"detail":"not found"}', { status: 404 })
        : new Response(
            JSON.stringify({
              since: '2026-11-05T10:00:00Z',
              generated_at: '2026-11-05T11:00:00Z',
              sessions: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          ),
    );
    return stub;
  };

  it('links every item to its conversation and says it shows this browser only', async () => {
    const { restore } = serve('absent');
    seed([conv('a', 'Asks', { messages: asking() }), conv('r', 'Running one')], { r: live('r') });
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    const asks = await screen.findByRole('link', { name: /^Asks/ });
    expect(asks.getAttribute('href')).toBe('/c/a');
    expect(screen.getByRole('link', { name: /^Running one/ }).getAttribute('href')).toBe('/c/r');
    expect(await screen.findByText(/This browser only/)).toBeTruthy();
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(within(needs).getByRole('link', { name: /^Asks/ })).toBeTruthy();
    const card = screen.getByRole('region', { name: 'All conversations' });
    expect(within(card).getByRole('heading', { name: /Running/ })).toBeTruthy();
    // A row appears once: the card does not repeat what the strip above it lists.
    expect(within(card).queryByRole('link', { name: /^Asks/ })).toBeNull();
    restore();
  });

  it('draws a thin indeterminate line under a running calculation, and past ten minutes says it is still running', async () => {
    const run = (job: string, startedAgoMs: number) => ({
      job_id: job,
      kind: 'xtb_opt',
      plan_step: '',
      started_at: new Date(Date.now() - startedAgoMs).toISOString(),
      state: 'running',
    });
    const stub = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            generated_at: '2026-11-05T11:00:00Z',
            sessions: [
              {
                session_id: 'r'.padEnd(32, '0'),
                owned: true,
                turn_running: false,
                awaiting: 0,
                queued: [],
                jobs_finished: [],
                jobs_running: [run('j-new', 90_000), run('j-old', 12 * 60_000)],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    seed([conv('r', 'Running one')]);
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    // The snapshot arrives after the first paint, so the row is looked up again until it has runs.
    const row = () => screen.getByRole('link', { name: /^Running one/ });
    await waitFor(() => expect(within(row()).getAllByRole('progressbar')).toHaveLength(2));
    const link = row();
    for (const bar of within(link).getAllByRole('progressbar')) {
      // No value: nothing the service reports says how far along it is, so none is claimed.
      expect(bar.getAttribute('aria-valuenow')).toBeNull();
    }
    expect(link.textContent).toContain('still running 12 min');
    expect(link.textContent).toContain('1:30');
    stub.restore();
  });

  it('feeds the snapshot to the tracker and says what it covers', async () => {
    const { restore } = serve('ok');
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/other devices/)).toBeTruthy();
    expect(useActivitySnapshot.getState().result?.state).toBe('ok');
    restore();
  });

  it('is calm when there is nothing', async () => {
    const { restore } = serve('absent');
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/All quiet/)).toBeTruthy();
    // Without the account's snapshot, quiet is only what this browser knows.
    expect(screen.getByText(/All quiet in this browser/)).toBeTruthy();
    expect(screen.queryByText(/Nothing is running or waiting on you/)).toBeNull();
    // A way to start, not a second statement of the same emptiness: no card, no section.
    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.getByRole('button', { name: /New conversation/ })).toBeTruthy();
    restore();
  });

  it('claims nothing is running only when the account’s snapshot says so', async () => {
    const { restore } = serve('ok');
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Nothing is running or waiting on you/)).toBeTruthy();
    expect(screen.queryByText(/in this browser/)).toBeNull();
    restore();
  });

  it('offers recent work when everything is quiet', async () => {
    const { restore } = serve('absent');
    seed([
      conv('a', 'Pka of acetic acid', {
        messages: [
          { id: 'u', role: 'user', text: 'q', at: now - 9e8 },
          assistant({ endedAt: now - 8e8 }),
        ],
      }),
    ]);
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    // Finished long ago: nothing to triage, and the conversation is one click away.
    expect(await screen.findByText(/All quiet/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Pka of acetic acid/ })).toBeTruthy();
    restore();
  });

  it('shows one card per project when the service has them', async () => {
    const { restore } = serve('absent');
    useProjects.setState({ status: 'ready', projects });
    seed(
      [
        conv('a', 'Asks', { projectId: 'p1', messages: asking() }),
        conv('r', 'Running', { projectId: 'p1' }),
      ],
      { r: live('r') },
    );
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('region', { name: 'Suzuki' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Buchwald' })).toBeNull();
    restore();
  });
});

describe('the board while the service is unreachable', () => {
  afterEach(() => queryClient.removeQueries({ queryKey: keys.health }));

  it('marks its counts as last known, like the strip', async () => {
    const { restore } = stubFetch(() => new Response('{"detail":"not found"}', { status: 404 }));
    seed([conv('r', 'Running one')], { r: live('r') });
    queryClient.setQueryData(keys.health, false);
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    expect(await screen.findByText('last known')).toBeTruthy();
    expect(screen.getByText(/Can’t reach the service — counts may be out of date/)).toBeTruthy();
    restore();
  });

  it('says nothing of the kind while the service answers', async () => {
    const { restore } = stubFetch(() => new Response('{"detail":"not found"}', { status: 404 }));
    seed([conv('r', 'Running one')], { r: live('r') });
    queryClient.setQueryData(keys.health, true);
    render(
      <MemoryRouter>
        <ActivityBoard />
      </MemoryRouter>,
    );
    await screen.findByText(/This browser only/);
    expect(screen.queryByText('last known')).toBeNull();
    restore();
  });
});

describe('reading the snapshot', () => {
  beforeEach(() => resetActivitySync());
  it('replaces the tracker’s runs only when the service gave one', async () => {
    useKnownJobs.setState({ jobs: { j0: { jobId: 'j0', sessionId: 's', startedAt: 1 } } });
    const absent = stubFetch(() => new Response('{}', { status: 404 }));
    expect((await refreshActivity(() => Promise.resolve(null))).state).toBe('absent');
    expect(Object.keys(useKnownJobs.getState().jobs)).toEqual(['j0']);
    absent.restore();
    resetActivityProbe();
    const ok = stubFetch(
      () =>
        new Response(
          JSON.stringify({
            since: '2026-11-05T10:00:00Z',
            generated_at: '2026-11-05T11:00:00Z',
            sessions: [
              {
                session_id: 's',
                owned: true,
                turn_running: true,
                queued: [],
                awaiting: 0,
                jobs_finished: [],
                jobs_running: [
                  {
                    job_id: 'j1',
                    kind: 'calc',
                    state: 'running',
                    started_at: '2026-11-05T10:30:00Z',
                  },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );
    expect((await refreshActivity(() => Promise.resolve(null), { force: true })).state).toBe('ok');
    expect(Object.values(useKnownJobs.getState().jobs).map((j) => [j.jobId, j.sessionId])).toEqual([
      ['j1', 's'],
    ]);
    // And the conversation it says has a turn running elsewhere reads as such.
    expect(useKnownJobs.getState().sessions).toEqual({ s: { turnRunning: true, awaiting: 0 } });
    ok.restore();
  });
});

describe('a question listed with the runs', () => {
  it('is not a run on the board', () => {
    seed([conv('b', 'Waiting')]);
    const activity: Activity = {
      sessions: [],
      jobs: [
        {
          jobId: 'q1',
          sessionId: 'b'.padEnd(32, '0'),
          kind: 'awaiting',
          planStep: null,
          startedAt: now - 60_000,
          running: true,
        },
      ],
      generatedAt: null,
    };
    const items = boardModel(useChatStore.getState(), null, activity, now).cards.flatMap((c) =>
      c.lanes.running.concat(c.lanes.finished),
    );
    expect(items.flatMap((i) => i.runs)).toEqual([]);
  });
});
