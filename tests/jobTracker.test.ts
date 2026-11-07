/**
 * The tracker's schedule and bounds: which runs it asks about, how often, how many reads a minute
 * it will spend, and what it does with an answer. The reads and the publishing are `checkJob`'s,
 * covered with the takeover reconcile in `tests/jobReconcile.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DurableJobStatus } from '../src/api/client.ts';
import { ApiError } from '../src/api/errors.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { GONE_GRACE_MS, recentlyGoneJobs, useKnownJobs } from '../src/state/knownJobs.ts';
import {
  HIDDEN_POLL_FLOOR_MS,
  MAX_POLLS_PER_MINUTE,
  POLL_CADENCE_MS,
  createJobTracker,
} from '../src/state/jobTracker.ts';
import { watchedSessionKey } from '../src/hooks/useJobStreams.ts';
import type { Note, StreamLeader } from '../src/state/jobStreamLeader.ts';
import type { Conversation } from '../src/state/types.ts';

const SID = 'a'.repeat(32);
const T0 = new Date('2026-11-05T10:00:00Z');

const status = (job_id: string, state: string): DurableJobStatus => ({
  job_id,
  status: state,
  summary: state === 'failed' ? 'did not converge' : 'ok',
  result: {},
  calc_refs: [],
  rationale: '',
});

/** A leader whose published notes land in the real store, as `applyNote` does. */
function leader(): StreamLeader & { notes: Note[] } {
  const notes: Note[] = [];
  return {
    id: 'tab',
    notes,
    isLeader: () => true,
    declare: () => undefined,
    watched: () => [],
    subscribe: () => () => undefined,
    publish: (note) => {
      notes.push(note);
      if (note.kind === 'job') useChatStore.getState().pushJobFinished(note.event, note.sessionId);
    },
    close: () => undefined,
  };
}

/** A conversation whose transcript launched `jobIds` just now. */
function conversationWith(jobIds: string[], sessionId = SID): string {
  const store = useChatStore.getState();
  const id = store.createConversation();
  store.setSessionId(id, sessionId);
  store.appendUserMessage(id, 'run these');
  const mid = store.startAssistantMessage(id);
  for (const jobId of jobIds) {
    store.applyEvent(id, mid, { type: 'job_started', job_id: jobId, kind: 'calc' });
  }
  store.finishTurn(id, mid, 'done');
  return id;
}

const reset = (): void => {
  useChatStore.setState({ conversations: {}, order: [], activeId: null, jobFeed: [], turns: {} });
  useKnownJobs.getState().clear();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  reset();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Long enough for a run first seen now to have been read once. */
const FIRST_READ_MS = (POLL_CADENCE_MS[0] as number) + 1_000;

const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms);
};

function tracker(getJob: ReturnType<typeof vi.fn>, over: { hidden?: () => boolean } = {}) {
  const tab = leader();
  const created = createJobTracker({
    tab,
    getToken: async () => null,
    getState: useChatStore.getState,
    getJob: getJob as never,
    ...(over.hidden ? { isHidden: over.hidden } : {}),
  });
  return { tab, tracker: created };
}

describe('the schedule', () => {
  it('asks after 15 s, then 30 s, 60 s, and every 2 min', async () => {
    conversationWith(['j1']);
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob);
    t.start();

    const reads: number[] = [];
    getJob.mockImplementation(async (id: string) => {
      reads.push(Date.now() - T0.getTime());
      return status(id, 'running');
    });
    await advance(6 * 60_000);
    t.stop();

    // 15, +30, +60, +120, +120 … (small slips from the 1 s minimum sleep are allowed).
    const gaps = reads.slice(1).map((at, i) => at - (reads[i] as number));
    expect(reads[0]).toBeGreaterThanOrEqual(POLL_CADENCE_MS[0] as number);
    expect(reads[0]).toBeLessThan((POLL_CADENCE_MS[0] as number) + 2_000);
    expect(gaps.slice(0, 3).map((g) => Math.round(g / 1_000))).toEqual([30, 60, 120]);
    expect(gaps[3]).toBeGreaterThanOrEqual(120_000);
  });

  it('publishes an ending once and stops asking about that run', async () => {
    const cid = conversationWith(['j1', 'j2']);
    const getJob = vi.fn(async (id: string) => status(id, id === 'j1' ? 'completed' : 'running'));
    const { tab, tracker: t } = tracker(getJob);
    t.start();
    await advance(FIRST_READ_MS);

    expect(tab.notes).toHaveLength(1);
    expect(tab.notes[0]).toMatchObject({
      kind: 'job',
      sessionId: SID,
      event: { type: 'job_completed', job_id: 'j1' },
    });
    expect(useChatStore.getState().jobFeed.map((j) => j.event.job_id)).toEqual(['j1']);
    expect(useChatStore.getState().jobFeed[0]?.conversationId).toBe(cid);

    const askedAboutJ1 = getJob.mock.calls.filter(([id]) => id === 'j1').length;
    await advance(5 * 60_000);
    expect(getJob.mock.calls.filter(([id]) => id === 'j1')).toHaveLength(askedAboutJ1);
    t.stop();
  });

  it('closes the launch row when the ending comes by any route', () => {
    const cid = conversationWith(['j1']);
    useChatStore
      .getState()
      .pushJobFinished({ type: 'job_completed', job_id: 'j1', summary: {} }, SID);

    const message = useChatStore.getState().conversations[cid]?.messages.at(-1);
    const row =
      message?.role === 'assistant' && message.trace.find((e) => e.kind === 'job_started');
    expect(row && row.job?.settled).toBe(true);
  });

  it('picks up a run launched after it started, and one the activity snapshot reports', async () => {
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob);
    t.start();
    expect(t.tracked()).toEqual([]);

    conversationWith(['late']);
    useKnownJobs.getState().ingestActivity({
      sessions: [],
      generatedAt: null,
      jobs: [
        {
          jobId: 'elsewhere',
          sessionId: 'b'.repeat(32),
          kind: 'calc',
          planStep: null,
          startedAt: 5,
          running: true,
        },
        {
          jobId: 'over',
          sessionId: 'b'.repeat(32),
          kind: 'calc',
          planStep: null,
          startedAt: 5,
          running: false,
        },
      ],
    });
    // Seen at the next idle scan (5 s), then asked a cadence later.
    await advance(2 * FIRST_READ_MS);

    expect(
      t
        .tracked()
        .map((j) => j.jobId)
        .sort(),
    ).toEqual(['elsewhere', 'late']);
    expect(getJob.mock.calls.map(([id]) => id).sort()).toEqual(['elsewhere', 'late']);
    t.stop();
  });

  it('forgets a known run once its ending is published', async () => {
    useKnownJobs.getState().ingestActivity({
      sessions: [],
      generatedAt: null,
      jobs: [
        {
          jobId: 'elsewhere',
          sessionId: SID,
          kind: 'calc',
          planStep: null,
          startedAt: 5,
          running: true,
        },
      ],
    });
    const getJob = vi.fn(async (id: string) => status(id, 'failed'));
    const { tab, tracker: t } = tracker(getJob);
    t.start();
    await advance(FIRST_READ_MS);

    expect(tab.notes[0]).toMatchObject({ event: { type: 'job_failed', job_id: 'elsewhere' } });
    expect(useKnownJobs.getState().jobs).toEqual({});
    t.stop();
  });

  it('does nothing before start and after stop', async () => {
    conversationWith(['j1']);
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob);
    await advance(60_000);
    expect(getJob).not.toHaveBeenCalled();

    t.start();
    t.start(); // idempotent
    t.stop();
    await advance(60_000);
    expect(getJob).not.toHaveBeenCalled();
    expect(t.tracked()).toEqual([]);
  });
});

describe('a run the last snapshot dropped', () => {
  const open = (jobId: string) => ({
    jobId,
    sessionId: SID,
    kind: 'calc',
    planStep: null,
    startedAt: 5,
    running: true,
  });

  it('is still asked about for the grace period, then let go', async () => {
    const known = useKnownJobs.getState();
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [open('gone')] });
    // The next snapshot no longer lists it as open, and no ending frame has come.
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [] });
    expect(useKnownJobs.getState().jobs).toEqual({});
    expect(recentlyGoneJobs().map((j) => j.jobId)).toEqual(['gone']);

    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob);
    t.start();
    expect(t.tracked().map((j) => j.jobId)).toEqual(['gone']);
    await advance(FIRST_READ_MS);
    expect(getJob.mock.calls.map(([id]) => id)).toEqual(['gone']);

    await advance(GONE_GRACE_MS + 6_000);
    expect(recentlyGoneJobs()).toEqual([]);
    expect(t.tracked()).toEqual([]);
    t.stop();
  });

  it('is published when the registry says it ended, and then forgotten', async () => {
    const known = useKnownJobs.getState();
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [open('gone')] });
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [] });
    const getJob = vi.fn(async (id: string) => status(id, 'completed'));
    const { tab, tracker: t } = tracker(getJob);
    t.start();
    await advance(FIRST_READ_MS);

    expect(tab.notes[0]).toMatchObject({ event: { type: 'job_completed', job_id: 'gone' } });
    expect(recentlyGoneJobs()).toEqual([]);
    t.stop();
  });

  it('is not kept once the snapshot lists it as open again', () => {
    const known = useKnownJobs.getState();
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [open('back')] });
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [] });
    known.ingestActivity({ sessions: [], generatedAt: null, jobs: [open('back')] });
    expect(recentlyGoneJobs()).toEqual([]);
  });
});

describe('the bounds', () => {
  it('spends at most its allowance in any minute, oldest overdue first', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `job-${String(i).padStart(2, '0')}`);
    conversationWith(ids);
    const times: number[] = [];
    const getJob = vi.fn(async (id: string) => {
      times.push(Date.now());
      return status(id, 'running');
    });
    const { tracker: t } = tracker(getJob);
    t.start();
    await advance(5 * 60_000);
    t.stop();

    // No sliding 60 s window holds more than the allowance.
    for (let i = 0; i < times.length; i += 1) {
      const inWindow = times.filter(
        (at) => at >= (times[i] as number) && at < (times[i] as number) + 60_000,
      );
      expect(inWindow.length).toBeLessThanOrEqual(MAX_POLLS_PER_MINUTE);
    }
    // And the backlog does drain: every run is asked at least once.
    expect(new Set(getJob.mock.calls.map(([id]) => id)).size).toBe(50);
  });

  it('asks the longest overdue run first when more are due than the allowance', async () => {
    // Older runs were read once and now wait 30 s; runs first seen after that wait only 15 s, so
    // the later arrivals are due first and the order of arrival is not the order of due.
    let clock = T0.getTime();
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const created = createJobTracker({
      tab: leader(),
      getToken: async () => null,
      getState: useChatStore.getState,
      getJob: getJob as never,
      now: () => clock,
    });
    const jobs: object[] = [];
    const open = (jobId: string): void => {
      jobs.push({
        jobId,
        sessionId: SID,
        kind: 'calc',
        planStep: null,
        startedAt: 5,
        running: true,
      });
      useKnownJobs
        .getState()
        .ingestActivity({ sessions: [], generatedAt: null, jobs: jobs as never });
    };
    /** One pass of the loop at the injected time: the idle scan is 5 s of timer. */
    const pass = async (): Promise<void> => {
      await advance(5_000);
    };

    created.start();
    const older = Array.from({ length: 25 }, (_, i) => `old-${String(i).padStart(2, '0')}`);
    older.forEach(open);
    await pass();
    clock += POLL_CADENCE_MS[0] as number;
    await pass();
    expect(new Set(getJob.mock.calls.map(([id]) => id)).size).toBe(25);
    getJob.mockClear();

    // Each newcomer is first seen a little later than the one before, all within the older runs'
    // 30 s wait.
    const newer = Array.from({ length: 25 }, (_, i) => `new-${String(i).padStart(2, '0')}`);
    for (const id of newer) {
      clock += 100;
      open(id);
      await pass();
    }
    expect(created.tracked()).toHaveLength(50);
    expect(getJob).not.toHaveBeenCalled();

    // Everything is overdue, the minute's allowance is spent no longer, and only 30 can be asked.
    clock += 2 * 60_000;
    await pass();
    created.stop();

    const asked = getJob.mock.calls.map(([id]) => id);
    expect(asked).toHaveLength(MAX_POLLS_PER_MINUTE);
    expect(asked.slice(0, newer.length)).toEqual(newer);
    expect(older).toEqual(expect.arrayContaining(asked.slice(newer.length)));
  });

  it('treats a run the registry does not know as still open, and slows down', async () => {
    conversationWith(['unborn']);
    const getJob = vi.fn(async () => {
      throw new ApiError('session_not_found', 'unknown job', 404);
    });
    const { tab, tracker: t } = tracker(getJob);
    t.start();
    await advance(30 * 60_000);
    t.stop();

    expect(tab.notes).toEqual([]);
    // Cadence alone would be ~15 reads in 30 min; the ten-minute gap after five misses cuts it.
    expect(getJob.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(getJob.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('treats a run this person may not read like one the registry does not know', async () => {
    conversationWith(['shared']);
    const getJob = vi.fn(async () => {
      throw new ApiError('forbidden', 'not yours', 403);
    });
    const { tab, tracker: t } = tracker(getJob);
    t.start();
    await advance(30 * 60_000);
    t.stop();

    expect(tab.notes).toEqual([]);
    expect(getJob.mock.calls.length).toBeLessThanOrEqual(10);
  });

  it('pauses everything for the Retry-After of a rate limit', async () => {
    conversationWith(['j1', 'j2']);
    let limited = true;
    const getJob = vi.fn(async (id: string) => {
      if (limited) {
        limited = false;
        throw new ApiError('rate_limited', 'slow down', 429, { retryAfterSeconds: 90 });
      }
      return status(id, 'running');
    });
    const { tracker: t } = tracker(getJob);
    t.start();
    await advance(FIRST_READ_MS);
    const afterLimit = getJob.mock.calls.length;
    await advance(60_000);
    expect(getJob.mock.calls.length).toBe(afterLimit);
    await advance(60_000);
    expect(getJob.mock.calls.length).toBeGreaterThan(afterLimit);
    t.stop();
  });

  it('asks a hidden tab no more than once a minute per run', async () => {
    conversationWith(['j1']);
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob, { hidden: () => true });
    t.start();
    await advance(5 * 60_000);
    t.stop();

    expect(getJob.mock.calls.length).toBeLessThanOrEqual(5);
    expect(getJob.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(HIDDEN_POLL_FLOOR_MS).toBe(60_000);
  });

  it('asks again soon when a hidden tab comes back', async () => {
    conversationWith(['j1']);
    let hidden = true;
    const getJob = vi.fn(async (id: string) => status(id, 'running'));
    const { tracker: t } = tracker(getJob, { hidden: () => hidden });
    t.start();
    await advance(61_000);
    const before = getJob.mock.calls.length;

    hidden = false;
    t.wake();
    await advance(FIRST_READ_MS);
    expect(getJob.mock.calls.length).toBeGreaterThan(before);
    t.stop();
  });
});

describe('what the stream watches', () => {
  it('ranks the active conversation, then ones with work in flight, then the most recent', () => {
    const idle = conversationWith([], 'i'.repeat(32));
    const calculating = conversationWith(['j1'], 'c'.repeat(32));
    const newest = conversationWith([], 'n'.repeat(32));
    const active = conversationWith([], 'x'.repeat(32));
    const store = useChatStore.getState();
    // `newest` was the last thing sent in; `calculating` the one before; `idle` long ago.
    useChatStore.setState((s) => ({
      activeId: active,
      conversations: {
        ...s.conversations,
        [idle]: { ...(s.conversations[idle] as Conversation), lastActivityAt: 1 },
        [calculating]: { ...(s.conversations[calculating] as Conversation), lastActivityAt: 2 },
        [newest]: { ...(s.conversations[newest] as Conversation), lastActivityAt: 3 },
        [active]: { ...(s.conversations[active] as Conversation), lastActivityAt: 0 },
      },
    }));
    expect(store).toBeDefined();

    const keys = watchedSessionKey(useChatStore.getState()).split(',');
    expect(keys).toEqual(['x'.repeat(32), 'c'.repeat(32), 'n'.repeat(32)]);
  });
});
