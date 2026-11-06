/**
 * One tab's read of `GET /activity` serves the account's other tabs: they take the snapshot over
 * the election's channel and skip their own read while it is fresh. Two tabs are two instances of
 * the modules, joined by a channel that clones what it carries and refuses what `isNote` refuses.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Activity } from '../src/api/activity.ts';
import { ACTIVITY_MIN_GAP_MS } from '../src/state/activitySync.ts';
import { isNote } from '../src/state/jobStreamLeader.ts';

const T0 = new Date('2026-11-06T10:00:00Z');
const SID = 'a'.repeat(32);

const snapshot = (jobId: string, generatedAt: string): Activity => ({
  generatedAt,
  sessions: [{ sessionId: SID, turnRunning: true, jobsRunning: 1, awaiting: 0, queued: 0 }],
  jobs: [{ jobId, sessionId: SID, kind: 'calc', planStep: null, startedAt: 5, running: true }],
});

const reads = vi.fn();
vi.mock('../src/api/activity.ts', async (original) => ({
  ...(await original<typeof import('../src/api/activity.ts')>()),
  fetchActivity: (...args: unknown[]) => reads(...args),
}));

interface Tab {
  sync: typeof import('../src/state/activitySync.ts');
  known: typeof import('../src/state/knownJobs.ts');
}

async function openTab(): Promise<Tab> {
  vi.resetModules();
  return {
    sync: await import('../src/state/activitySync.ts'),
    known: await import('../src/state/knownJobs.ts'),
  };
}

/** The channel between two tabs: what A shares, B receives as a clone, if it is a note at all. */
function join(from: Tab, to: Tab): void {
  from.sync.setActivityShare((activity, readAt, at) => {
    const note = structuredClone({ kind: 'activity' as const, activity, readAt, at });
    expect(isNote(note)).toBe(true);
    to.sync.adoptSharedActivity(note.activity, note.readAt, note.at);
  });
}

const auth = async () => null;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  reads.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a snapshot read in one tab', () => {
  it('is the other tab’s state, and that tab’s unforced read within the gap asks nothing', async () => {
    const a = await openTab();
    const b = await openTab();
    join(a, b);
    reads.mockResolvedValue({ state: 'ok', activity: snapshot('j1', '2026-11-06T10:00:00Z') });

    await a.sync.refreshActivity(auth);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(Object.values(b.known.useKnownJobs.getState().jobs).map((j) => j.jobId)).toEqual(['j1']);
    expect(b.known.useActivitySnapshot.getState().result?.state).toBe('ok');

    await vi.advanceTimersByTimeAsync(ACTIVITY_MIN_GAP_MS - 1_000);
    await b.sync.refreshActivity(auth);
    expect(reads).toHaveBeenCalledTimes(1);

    // A forced read (a frame named a change) still asks, and so does a poll once the share is stale.
    await b.sync.refreshActivity(auth, { force: true });
    expect(reads).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(ACTIVITY_MIN_GAP_MS + 1_000);
    await b.sync.refreshActivity(auth);
    expect(reads).toHaveBeenCalledTimes(3);
  });

  it('is not applied again to the tab that read it, nor over a newer one', async () => {
    const a = await openTab();
    reads.mockResolvedValue({ state: 'ok', activity: snapshot('j1', '2026-11-06T10:00:00Z') });
    await a.sync.refreshActivity(auth);
    const { revision } = a.known.useKnownJobs.getState();
    const held = a.known.useActivitySnapshot.getState();

    // Its own broadcast coming back, and an older read of another tab arriving late.
    a.sync.adoptSharedActivity(snapshot('j1', 'x'), held.at - 100, held.at);
    a.sync.adoptSharedActivity(snapshot('old', 'y'), held.at - 5_000, held.at - 4_000);

    expect(a.known.useKnownJobs.getState().revision).toBe(revision);
    expect(a.known.useActivitySnapshot.getState()).toBe(held);
  });

  it('is shared only when it is a snapshot: an absent or failed read tells the others nothing', async () => {
    const a = await openTab();
    const shared = vi.fn();
    a.sync.setActivityShare(shared);
    reads.mockResolvedValueOnce({ state: 'failed' }).mockResolvedValueOnce({ state: 'absent' });
    await a.sync.refreshActivity(auth, { force: true });
    await a.sync.refreshActivity(auth, { force: true });
    expect(shared).not.toHaveBeenCalled();
  });
});

describe('a note about activity', () => {
  const activity = snapshot('j1', '2026-11-06T10:00:00Z');
  it('is accepted with its shape and refused without', () => {
    expect(isNote({ kind: 'activity', activity, readAt: 1, at: 2 })).toBe(true);
    expect(isNote({ kind: 'activity', activity, readAt: 1 })).toBe(false);
    expect(
      isNote({
        kind: 'activity',
        activity: { ...activity, jobs: [{ jobId: 1 }] },
        readAt: 1,
        at: 2,
      }),
    ).toBe(false);
    expect(
      isNote({ kind: 'activity', activity: { ...activity, sessions: 'x' }, readAt: 1, at: 2 }),
    ).toBe(false);
    expect(isNote({ kind: 'activity', activity: null, readAt: 1, at: 2 })).toBe(false);
  });
});
