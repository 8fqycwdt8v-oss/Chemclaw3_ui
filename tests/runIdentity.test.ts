/**
 * A run is its job id in its conversation, and one launch of it is told from the next by its seq:
 * the service hashes a request into the job id and may execute a failed run again under it. This
 * pins what the feed, the status model, the reconcile and the tracker make of that, and that a
 * cancelled or unrecorded end is not read as a failure.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeEvent, type JobTerminalEvent } from '../shared/events.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { conversationStatus, statusContext } from '../src/state/conversationStatus.ts';
import { awaitedJobs } from '../src/state/jobReconcile.ts';
import { createJobTracker } from '../src/state/jobTracker.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import { eventForJob } from '../src/state/notifyEvents.ts';
import { runKey, seqNewer } from '../src/state/runs.ts';
import type { DurableJobStatus } from '../src/api/client.ts';
import type { Note, StreamLeader } from '../src/state/jobStreamLeader.ts';
import { readActivity } from '../src/api/activity.ts';

const S1 = 'a'.repeat(32);
const S2 = 'b'.repeat(32);

const done = (jobId: string): JobTerminalEvent =>
  normalizeEvent({ type: 'job_completed', job_id: jobId, session_id: S1, summary: {} }) as never;
const failed = (jobId: string, outcome?: string): JobTerminalEvent =>
  normalizeEvent({
    type: 'job_failed',
    job_id: jobId,
    session_id: S1,
    reason: 'x',
    ...(outcome ? { outcome } : {}),
  }) as never;

function conversationWith(sessionId: string, unviewed = false): string {
  const store = useChatStore.getState();
  const id = store.createConversation();
  store.setSessionId(id, sessionId);
  store.appendUserMessage(id, 'run it');
  // Not looked at since before anything that follows.
  if (unviewed) {
    useChatStore.setState((st) => ({
      conversations: { ...st.conversations, [id]: { ...st.conversations[id]!, lastViewedAt: 1 } },
    }));
  }
  return id;
}

/** Launch `jobId` in a fresh turn of the conversation, as the turn stream would. */
function launch(id: string, jobId: string, kind = 'calc'): void {
  const store = useChatStore.getState();
  const mid = store.startAssistantMessage(id);
  store.applyEvent(id, mid, { type: 'job_started', job_id: jobId, kind });
  store.finishTurn(id, mid, 'done');
}

const statusOf = (id: string, now = Date.now()) => {
  const s = useChatStore.getState();
  return conversationStatus(s.conversations[id]!, { ...statusContext(s, id, false), now });
};

beforeEach(() => {
  useChatStore.setState({ conversations: {}, order: [], activeId: null, jobFeed: [], turns: {} });
  useKnownJobs.getState().clear();
});

describe('which launch an ending closes', () => {
  it('replaces the ending of an earlier launch when a later one ends', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(failed('j'), S1, false, '1');
    store.pushJobFinished(done('j'), S1, false, '2');
    const feed = useChatStore.getState().jobFeed;
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ seq: '2', seen: false });
    expect(feed[0]?.event.type).toBe('job_completed');
  });

  it('ignores an ending replayed for a launch already held, or an earlier one', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(done('j'), S1, false, '5');
    store.pushJobFinished(done('j'), S1, false, '5');
    store.pushJobFinished(failed('j'), S1, false, '3');
    expect(useChatStore.getState().jobFeed.map((i) => [i.event.type, i.seq])).toEqual([
      ['job_completed', '5'],
    ]);
  });

  it('keeps the first ending when neither says which launch it was (the old, idempotent reading)', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(failed('j'), S1);
    store.pushJobFinished(done('j'), S1);
    expect(useChatStore.getState().jobFeed).toHaveLength(1);
  });

  it('holds the same job id in two conversations as two runs', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(done('j'), S1, false, '1');
    store.pushJobFinished(done('j'), S2, false, '1');
    expect(
      useChatStore
        .getState()
        .jobFeed.map((i) => i.sessionId)
        .sort(),
    ).toEqual([S1, S2]);
  });

  it('takes the ending when told the run began again, with no seq to compare', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(failed('j'), S1);
    store.pushJobFinished(done('j'), S1, false, null, true);
    expect(useChatStore.getState().jobFeed[0]?.event.type).toBe('job_completed');
  });

  it('drops the held ending when a later launch starts, but not for a start it has already seen end', () => {
    const store = useChatStore.getState();
    store.pushJobFinished(done('j'), S1, false, '5');
    // The lookback a new leader replays: the start of the launch that already ended.
    store.supersedeJob('j', S1, '5');
    expect(useChatStore.getState().jobFeed).toHaveLength(1);
    store.supersedeJob('j', S1, '6');
    expect(useChatStore.getState().jobFeed).toHaveLength(0);
    // And the replayed ending of the old launch does not bring the card back as news.
    store.supersedeJob('j', S1, null);
    expect(useChatStore.getState().jobFeed).toHaveLength(0);
  });

  it('compares launch counts past 2^53 as numbers', () => {
    expect(seqNewer('9007199254740993', '9007199254740992')).toBe(true);
    expect(seqNewer('10', '9')).toBe(true);
    expect(seqNewer('009', '10')).toBe(false);
  });
});

describe('a run launched again reads as running', () => {
  it('in a transcript that holds its earlier ending', () => {
    const id = conversationWith(S1);
    launch(id, 'j');
    useChatStore.getState().pushJobFinished(done('j'), S1);
    expect(statusOf(id).state).not.toBe('calculating');
    // The service runs it again: a new launch row, after the ending.
    vi.useFakeTimers({ now: Date.now() + 5_000, toFake: ['Date'] });
    try {
      launch(id, 'j');
      expect(statusOf(id, Date.now()).state).toBe('calculating');
    } finally {
      vi.useRealTimers();
    }
  });

  it('when the snapshot lists it running after an ending this browser saw', () => {
    const id = conversationWith(S1);
    useChatStore.getState().pushJobFinished(done('j'), S1);
    const seen = useChatStore.getState().jobFeed[0]!.receivedAt;
    const snapshot = (startedAt: number) =>
      readActivity({
        sessions: [
          {
            session_id: S1,
            turn_running: false,
            awaiting: 0,
            queued: [],
            jobs_finished: [],
            jobs_running: [{ job_id: 'j', kind: 'calc', state: 'running', started_at: startedAt }],
          },
        ],
      })!;
    // Began before the ending was seen: the same run, which is over.
    useKnownJobs.getState().ingestActivity(snapshot(seen - 60_000));
    expect(statusOf(id).state).not.toBe('calculating');
    // Began after it: a later launch.
    useKnownJobs.getState().ingestActivity(snapshot(seen + 60_000));
    expect(statusOf(id).state).toBe('calculating');
  });

  it('is polled by the tracker, which does not take the old ending for this one', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-05T10:00:00Z') });
    try {
      const id = conversationWith(S1);
      launch(id, 'j');
      useChatStore.getState().pushJobFinished(done('j'), S1);
      expect(awaitedJobs(useChatStore.getState())).toEqual([]);
      vi.setSystemTime(Date.now() + 10_000);
      launch(id, 'j');
      expect(awaitedJobs(useChatStore.getState()).map((j) => j.jobId)).toEqual(['j']);

      const notes: Note[] = [];
      const tab = {
        id: 't',
        isLeader: () => true,
        declare: () => undefined,
        watched: () => [],
        subscribe: () => () => undefined,
        publish: (n: Note) => notes.push(n),
        close: () => undefined,
      } as unknown as StreamLeader;
      const getJob = vi.fn(async (): Promise<DurableJobStatus> => ({
        job_id: 'j',
        status: 'completed',
        summary: '',
        result: {},
        calc_refs: [],
        rationale: '',
      }));
      const tracker = createJobTracker({
        tab,
        getToken: async () => null,
        getState: useChatStore.getState,
        getJob,
        isHidden: () => false,
      });
      tracker.start();
      expect(tracker.tracked().map((j) => j.jobId)).toEqual(['j']);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(getJob).toHaveBeenCalled();
      // The second launch's ending replaces the first's card rather than being dropped as a repeat.
      expect(notes[0]).toMatchObject({ kind: 'job', relaunch: true });
      tracker.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a pending question is not a calculation', () => {
  it('is not counted from a transcript, the tracker or the snapshot', () => {
    const id = conversationWith(S1);
    launch(id, 'q', 'awaiting');
    expect(statusOf(id).runningJobs).toBe(0);
    expect(awaitedJobs(useChatStore.getState())).toEqual([]);

    useKnownJobs.getState().ingestActivity(
      readActivity({
        sessions: [
          {
            session_id: S1,
            turn_running: false,
            awaiting: 1,
            queued: [],
            jobs_finished: [],
            jobs_running: [{ job_id: 'q', kind: 'awaiting', state: 'waiting' }],
          },
        ],
      })!,
    );
    expect(Object.keys(useKnownJobs.getState().jobs)).toEqual([]);
    // It is still a question waiting on the person.
    expect(statusOf(id).state).toBe('needs_you');
  });
});

describe('how a run that did not complete ended', () => {
  it('reads a frame with no outcome as a failure', () => {
    expect(failed('j')).toMatchObject({ outcome: 'failed' });
    expect(failed('j', 'something-new')).toMatchObject({ outcome: 'failed' });
  });

  it('says a cancelled run is neither a failure nor news, and notifies nothing', () => {
    const id = conversationWith(S1, true);
    useChatStore.getState().pushJobFinished(failed('j', 'cancelled'), S1);
    const [item] = useChatStore.getState().jobFeed;
    expect(item).toMatchObject({ seen: true });
    expect(eventForJob(item!)).toBeNull();
    expect(statusOf(id).state).not.toBe('failed');
  });

  it('says an end with no recorded result is neutral, in its own words', () => {
    const id = conversationWith(S1, true);
    useChatStore.getState().pushJobFinished(failed('j', 'unknown'), S1);
    const status = statusOf(id);
    expect(status.state).toBe('unread');
    expect(status.line).toBe('Calculation ended — no result recorded');
    expect(eventForJob(useChatStore.getState().jobFeed[0]!)).toMatchObject({
      kind: 'job_ended',
      title: 'Calculation ended',
    });
  });

  it('still reads a plain failure as one', () => {
    const id = conversationWith(S1, true);
    useChatStore.getState().pushJobFinished(failed('j'), S1);
    expect(statusOf(id).state).toBe('failed');
  });
});

describe('the known runs, keyed by what the service names', () => {
  it('holds a run per conversation, and forgets only the one that ended', () => {
    const at = (sessionId: string) =>
      readActivity({
        sessions: [
          {
            session_id: sessionId,
            turn_running: false,
            awaiting: 0,
            queued: [],
            jobs_finished: [],
            jobs_running: [{ job_id: 'j', kind: 'calc', state: 'running' }],
          },
        ],
      })!.jobs;
    const known = useKnownJobs.getState();
    known.ingestActivity({
      sessions: [],
      generatedAt: null,
      jobs: [...at(S1), ...at(S2)],
    });
    expect(Object.keys(useKnownJobs.getState().jobs)).toHaveLength(2);
    known.forget('j', S1);
    expect(Object.keys(useKnownJobs.getState().jobs)).toEqual([runKey('j', S2)]);
  });

  it('is not changed by an id that names a prototype', () => {
    const ids = ['__proto__', 'constructor', 'toString'];
    useKnownJobs.getState().ingestActivity({
      sessions: ids.map((sessionId) => ({
        sessionId,
        turnRunning: true,
        jobsRunning: 0,
        awaiting: 1,
        queued: 0,
      })),
      generatedAt: null,
      jobs: ids.map((jobId) => ({
        jobId,
        sessionId: '__proto__',
        kind: 'calc',
        planStep: null,
        startedAt: 1,
        running: true,
      })),
    });
    const state = useKnownJobs.getState();
    expect(Object.keys(state.jobs)).toHaveLength(3);
    expect(Object.keys(state.sessions).sort()).toEqual([...ids].sort());
    expect(({} as Record<string, unknown>).turnRunning).toBeUndefined();
    expect(Object.getPrototypeOf(state.sessions)).toBeNull();
    state.noteAwaitingRequest('__proto__', S1, true);
    expect(Object.keys(useKnownJobs.getState().awaitingRequests)).toEqual(['__proto__']);
    expect(({} as { sessionId?: string }).sessionId).toBeUndefined();
  });

  it('keeps no more than 500 waiting questions, dropping the oldest', () => {
    const known = useKnownJobs.getState();
    for (let i = 0; i < 520; i += 1) known.noteAwaitingRequest(`r${i}`, S1, true, i + 1);
    const held = Object.keys(useKnownJobs.getState().awaitingRequests);
    expect(held).toHaveLength(500);
    expect(held).not.toContain('r0');
    expect(held).toContain('r519');
  });

  it('bounds the notification list of open questions the same way', () => {
    for (let i = 0; i < 520; i += 1) {
      useChatStore.getState().noteAwaiting({
        type: 'awaiting_answer',
        request_id: `r${i}`,
        state: 'waiting',
      } as never);
    }
    const held = useChatStore.getState().awaiting;
    expect(held).toHaveLength(500);
    expect(held.at(-1)).toBe('r519');
  });
});

afterEach(() => {
  vi.useRealTimers();
});
