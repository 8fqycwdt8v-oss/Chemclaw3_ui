import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ABSENT_RECHECK_MS,
  fetchActivity,
  readActivity,
  clockOffset,
  resetActivityProbe,
} from '../src/api/activity.ts';

/** A snapshot as the service shapes it: jobs sit inside their session, in two lists. */
const snapshot = {
  since: '2026-11-05T10:00:00Z',
  generated_at: '2026-11-05T11:00:00Z',
  durable: true,
  sessions: [
    {
      session_id: 's1',
      owned: true,
      title: 'Ligand screen',
      turn_running: true,
      queued: [{ ticket: 3, enqueued_at: '2026-11-05T10:59:00Z', position: 1 }],
      awaiting: 2,
      jobs_running: [
        {
          job_id: 'j1',
          kind: 'xtb optimisation',
          plan_step: 'Optimise',
          started_at: '2026-11-05T10:30:00Z',
          state: 'running',
        },
      ],
      jobs_finished: [
        {
          job_id: 'j2',
          kind: 'dft',
          started_at: '2026-11-05T09:00:00Z',
          ended_at: '2026-11-05T10:45:00Z',
          state: 'completed',
        },
      ],
    },
    { owned: true, turn_running: true },
  ],
};

describe('readActivity', () => {
  it('flattens the sessions and their two job lists, dropping rows with no id', () => {
    const activity = readActivity(snapshot);
    expect(activity?.sessions).toEqual([
      { sessionId: 's1', turnRunning: true, jobsRunning: 1, awaiting: 2, queued: 1 },
    ]);
    expect(activity?.jobs).toEqual([
      {
        jobId: 'j1',
        sessionId: 's1',
        kind: 'xtb optimisation',
        planStep: 'Optimise',
        startedAt: Date.parse('2026-11-05T10:30:00Z'),
        running: true,
        endedAt: null,
      },
      {
        jobId: 'j2',
        sessionId: 's1',
        kind: 'dft',
        planStep: null,
        startedAt: Date.parse('2026-11-05T09:00:00Z'),
        running: false,
        endedAt: Date.parse('2026-11-05T10:45:00Z'),
      },
    ]);
  });

  it('says a run is open by the list it came in, not by a state word', () => {
    const activity = readActivity({
      sessions: [
        {
          session_id: 's1',
          jobs_running: [{ job_id: 'a', state: 'some-new-word' }],
          jobs_finished: [{ job_id: 'b', state: 'running' }],
        },
      ],
    });
    expect(activity?.jobs.map((j) => [j.jobId, j.running])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('keeps the service’s clock for the next read', () => {
    expect(readActivity(snapshot)?.generatedAt).toBe('2026-11-05T11:00:00Z');
    expect(readActivity({ sessions: [] })?.generatedAt).toBeNull();
  });

  it('is null for a body that is not a snapshot, so a proxy page is not "nothing running"', () => {
    expect(readActivity('<html>')).toBeNull();
    expect(readActivity(null)).toBeNull();
    expect(readActivity([])).toBeNull();
    // No list of conversations at all is not a snapshot either: an empty object must not read as
    // "nothing is running".
    expect(readActivity({})).toBeNull();
  });

  it('defaults a snapshot that lists no conversations to empty lists', () => {
    expect(readActivity({ sessions: [] })).toEqual({ sessions: [], jobs: [], generatedAt: null });
  });
});

describe('fetchActivity', () => {
  const auth = () => Promise.resolve(null);
  beforeEach(() => resetActivityProbe());
  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown = {}) =>
    vi.fn((_url: string, _init?: RequestInit) =>
      Promise.resolve(new Response(JSON.stringify(body), { status })),
    );

  it('is absent on a 404 and does not ask again within the recheck window', async () => {
    const fetchMock = respond(404);
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchActivity(auth, { now: 1_000 })).toEqual({ state: 'absent' });
    expect(await fetchActivity(auth, { now: 2_000 })).toEqual({ state: 'absent' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fetchActivity(auth, { now: 1_000 + ABSENT_RECHECK_MS + 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('treats a 200 that is not a snapshot as absent', async () => {
    vi.stubGlobal('fetch', respond(200, 'nope'));
    expect(await fetchActivity(auth)).toEqual({ state: 'absent' });
  });

  it('is failed on a server error or a network error, and absent is not remembered for it', async () => {
    vi.stubGlobal('fetch', respond(500));
    expect(await fetchActivity(auth, { now: 1 })).toEqual({ state: 'failed' });
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('down'))),
    );
    expect(await fetchActivity(auth, { now: 2 })).toEqual({ state: 'failed' });
  });

  it('returns the snapshot when the route exists', async () => {
    vi.stubGlobal('fetch', respond(200, snapshot));
    const result = await fetchActivity(auth);
    expect(result.state).toBe('ok');
  });

  it('reads `durable: false` as a service that cannot tell, and remembers it', async () => {
    const fetchMock = respond(200, { ...snapshot, durable: false, sessions: [] });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchActivity(auth)).toEqual({ state: 'absent', nonDurable: true });
    expect(await fetchActivity(auth)).toEqual({ state: 'absent', nonDurable: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads an empty snapshot that is durable as "nothing is running"', async () => {
    vi.stubGlobal('fetch', respond(200, { ...snapshot, sessions: [] }));
    expect(await fetchActivity(auth)).toMatchObject({
      state: 'ok',
      activity: { sessions: [], jobs: [] },
    });
  });

  it('asks since the service’s own clock, as an ISO instant the BFF admits', async () => {
    const fetchMock = respond(200, snapshot);
    vi.stubGlobal('fetch', fetchMock);
    await fetchActivity(auth, { since: '2026-11-05T11:00:00.123456+00:00' });
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(
      /\/activity\?since=2026-11-05T11%3A00%3A00\.123456%2B00%3A00$/,
    );
    await fetchActivity(auth);
    expect(fetchMock.mock.calls[1]?.[0]).toMatch(/\/activity$/);
  });
});

describe('a service clock that differs from this browser’s', () => {
  const body = (startedAt: string) => ({
    sessions: [
      {
        session_id: 'a'.repeat(32),
        jobs_running: [{ job_id: 'j1', kind: 'calc', started_at: startedAt }],
      },
    ],
  });

  it('moves the service’s dates onto this browser’s clock by the measured offset', () => {
    const served = Date.parse('2026-01-01T12:00:00Z');
    const offset = clockOffset('2026-01-01T12:00:10Z', null, served - 50, served + 50);
    expect(offset).toBe(10_000);
    expect(readActivity(body('2026-01-01T12:00:05Z'), offset)?.jobs[0]?.startedAt).toBe(
      Date.parse('2026-01-01T11:59:55Z'),
    );
  });

  it('ignores noise and a clock that is plainly not measuring this read', () => {
    const now = Date.now();
    expect(clockOffset(new Date(now + 800).toISOString(), null, now - 50, now + 50)).toBe(0);
    expect(clockOffset('2020-01-01T00:00:00Z', null, now - 50, now + 50)).toBe(0);
    expect(clockOffset(null, null, now, now)).toBe(0);
  });
});
