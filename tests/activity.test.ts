import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ABSENT_RECHECK_MS,
  fetchActivity,
  readActivity,
  resetActivityProbe,
} from '../src/api/activity.ts';

describe('readActivity', () => {
  it('reads sessions and jobs, dropping rows with no id', () => {
    const activity = readActivity({
      sessions: [
        { session_id: 's1', turn_running: true, jobs_running: 2, project_id: 'p1' },
        { turn_running: true },
      ],
      jobs: [
        { job_id: 'j1', session_id: 's1', kind: 'calc', state: 'running', started_at: 5 },
        { job_id: 'j2', session_id: 's1', status: 'completed' },
        { job_id: 'j3' },
      ],
    });
    expect(activity?.sessions).toEqual([
      { sessionId: 's1', turnRunning: true, jobsRunning: 2, projectId: 'p1' },
    ]);
    expect(activity?.jobs.map((j) => [j.jobId, j.running])).toEqual([
      ['j1', true],
      ['j2', false],
    ]);
  });

  it('is null for a body that is not a snapshot, so a proxy page is not "nothing running"', () => {
    expect(readActivity('<html>')).toBeNull();
    expect(readActivity(null)).toBeNull();
    expect(readActivity([])).toBeNull();
  });

  it('defaults a snapshot that names nothing to empty lists', () => {
    expect(readActivity({})).toEqual({ sessions: [], jobs: [] });
  });
});

describe('fetchActivity', () => {
  const auth = () => Promise.resolve(null);
  beforeEach(() => resetActivityProbe());
  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown = {}) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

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
    vi.stubGlobal('fetch', respond(200, { sessions: [{ session_id: 's', turn_running: true }] }));
    const result = await fetchActivity(auth, { since: 5 });
    expect(result.state).toBe('ok');
  });
});
