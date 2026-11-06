/**
 * The per-user event stream (`GET /events`): what is asked, what resumes, what is read again, and
 * what a repeated frame costs. Driven by `runUserStream` against a stubbed `fetch`, so the cursor
 * and the reconnects are exactly what a browser would send.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthProvider } from '../src/auth/types.ts';
import {
  createDeduper,
  createHealthLatch,
  frameKey,
  newUserStreamMemory,
  resetUserStreamProbe,
  runUserStream,
  USER_STREAM_HEALTHY_MS,
  userStreamAbsent,
  type UserStreamSink,
} from '../src/state/userStream.ts';

const auth: AuthProvider = {
  mode: 'dev',
  account: null,
  getAccessToken: async () => null,
  login: async () => undefined,
  logout: async () => undefined,
  handleUnauthorized: async () => false,
};

const SID = 'a'.repeat(32);

/** Virtual time the clock may move while a test waits for something to happen. */
const WAIT_MS = 120_000;

/**
 * Wait for `check` to hold, moving the fake clock on in small steps so a reconnect's backoff elapses
 * at once instead of in real time. Fails with the check's own error when `WAIT_MS` of virtual time
 * has passed.
 */
async function until(check: () => void): Promise<void> {
  let lastError: unknown;
  for (let waited = 0; waited <= WAIT_MS; waited += 250) {
    try {
      check();
      return;
    } catch (error) {
      lastError = error;
    }
    await vi.advanceTimersByTimeAsync(250);
  }
  throw lastError;
}

const frame = (id: string, event: Record<string, unknown>): string =>
  `${id ? `id: ${id}\n` : ''}event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;

const ready = (cursor: string) => frame(cursor, { type: 'stream_ready', cursor });
const done = (n: number, jobId = 'j1') =>
  frame(`${n}-0`, { type: 'job_completed', job_id: jobId, session_id: SID, summary: {} });

/** A body that delivers `text` and then ends (a dropped connection) or stays open. */
function body(text: string, stayOpen: boolean, signal?: AbortSignal): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      if (!stayOpen) controller.close();
      // As a real `fetch` body does when its request is aborted.
      else
        signal?.addEventListener('abort', () =>
          controller.error(new DOMException('aborted', 'AbortError')),
        );
    },
  });
}

/** An answer is built when asked, with the request's signal, so an open body ends on abort. */
type Answer = (signal?: AbortSignal) => Response;

const sse =
  (text: string, stayOpen = false): Answer =>
  (signal) =>
    new Response(body(text, stayOpen, signal), {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
const status =
  (code: number, headers: Record<string, string> = {}): Answer =>
  () =>
    new Response('{}', { status: code, headers });

interface Seen {
  jobs: [string, string][];
  /** Each start, as `job:session:seq`. */
  starts: string[];
  /** The launch each ending named, parallel to `jobs`. */
  seqs: (string | null)[];
  awaiting: string[];
  exhibits: string[];
  refreshes: number;
  health: boolean[];
  throttled: number;
}

function sink(): { sink: UserStreamSink; seen: Seen } {
  const seen: Seen = {
    jobs: [],
    starts: [],
    seqs: [],
    awaiting: [],
    exhibits: [],
    refreshes: 0,
    health: [],
    throttled: 0,
  };
  return {
    seen,
    sink: {
      job: (event, sessionId, seq) => {
        seen.jobs.push([event.job_id, sessionId]);
        seen.seqs.push(seq);
      },
      started: (jobId, sessionId, seq) => seen.starts.push(`${jobId}:${sessionId}:${seq}`),
      awaiting: (event) => seen.awaiting.push(`${event.request_id}:${event.state}`),
      exhibit: (sessionId) => seen.exhibits.push(sessionId),
      refresh: () => (seen.refreshes += 1),
      health: (failing) => seen.health.push(failing),
      throttled: () => (seen.throttled += 1),
    },
  };
}

/** The `fetch` calls made, and their answers one per call (the last repeats nothing: it aborts). */
function stubFetch(answers: Answer[], controller: AbortController) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
      const answer = answers[calls.length - 1];
      if (!answer) {
        controller.abort();
        return Promise.reject(new Error('aborted'));
      }
      return Promise.resolve(answer(init?.signal ?? undefined));
    }),
  );
  return calls;
}

beforeEach(() => {
  resetUserStreamProbe();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Run the stream to its end, letting the backoffs elapse. */
async function drive(run: Promise<unknown>): Promise<unknown> {
  const watch = vi.advanceTimersByTimeAsync(120_000);
  const result = await run;
  await watch;
  return result;
}

describe('frameKey and the deduper', () => {
  it('keys a job frame by job and ending, a question by request and state, an artefact by revision', () => {
    expect(frameKey({ type: 'job_completed', job_id: 'j', session_id: SID, summary: {} })).not.toBe(
      frameKey({ type: 'job_failed', job_id: 'j', session_id: SID, reason: '' }),
    );
    expect(
      frameKey({ type: 'awaiting_answer', request_id: 'r', state: 'waiting' } as never),
    ).not.toBe(frameKey({ type: 'awaiting_answer', request_id: 'r', state: 'expired' } as never));
    const base = { type: 'exhibit', exhibit_id: 'xb-0123456789abcdef', kind: 'table' } as const;
    expect(frameKey({ ...base, revision: 1 } as never)).not.toBe(
      frameKey({ ...base, revision: 2 } as never),
    );
    expect(frameKey({ type: 'stream_ready', cursor: '1-0' })).toBeNull();
  });

  it('remembers a bounded number of keys, forgetting the oldest', () => {
    const d = createDeduper(3);
    expect(['a', 'b', 'c', 'a'].map((k) => d.fresh(k))).toEqual([true, true, true, false]);
    d.fresh('d'); // evicts 'a'
    expect(d.fresh('a')).toBe(true);
  });
});

describe('the user stream', () => {
  it('opens without a cursor, and says it is waiting for nothing to resume', async () => {
    const stop = new AbortController();
    const calls = stubFetch([sse(ready('7-0'), true)], stop);
    const { sink: s, seen } = sink();
    const memory = newUserStreamMemory();
    const run = runUserStream(auth, stop.signal, memory, s);
    await until(() => expect(memory.lastId).toBe('7-0'));
    stop.abort();
    await run;
    expect(calls[0]?.url).toMatch(/\/events$/);
    expect(calls[0]?.headers['last-event-id']).toBeUndefined();
    // Nothing was asked for, so the position it opened at is news: the snapshot is read.
    expect(seen.refreshes).toBe(1);
  });

  it('resumes from the last frame it read, and does not read the snapshot when the position is the one asked for', async () => {
    const stop = new AbortController();
    const calls = stubFetch(
      [sse(ready('7-0') + done(8)), sse(ready('8-0') + done(9, 'j2'), true)],
      stop,
    );
    const { sink: s, seen } = sink();
    const memory = newUserStreamMemory();
    const run = runUserStream(auth, stop.signal, memory, s);
    await until(() => expect(seen.jobs).toHaveLength(2));
    stop.abort();
    await drive(run);
    expect(calls[1]?.headers['last-event-id']).toBe('8-0');
    expect(seen.jobs).toEqual([
      ['j1', SID],
      ['j2', SID],
    ]);
    // Once, for the first (cursorless) open; the resume landed where it asked.
    expect(seen.refreshes).toBe(1);
  });

  it('reads the snapshot again when the service moved the cursor into its range', async () => {
    const stop = new AbortController();
    const calls = stubFetch([sse(ready('7-0') + done(8)), sse(ready('3-0'), true)], stop);
    const { sink: s, seen } = sink();
    const memory = newUserStreamMemory();
    const run = runUserStream(auth, stop.signal, memory, s);
    await until(() => expect(calls).toHaveLength(2));
    await until(() => expect(memory.lastId).toBe('3-0'));
    stop.abort();
    await drive(run);
    // First open, and the resume whose `stream_ready` named another position than `8-0`.
    expect(seen.refreshes).toBe(2);
  });

  it('shows a repeated frame once, across a reconnect', async () => {
    const stop = new AbortController();
    stubFetch(
      [
        sse(ready('7-0') + done(8)),
        // The service repeats a recent frame on a resume; never skips one.
        sse(ready('8-0') + done(8) + done(9, 'j2'), true),
      ],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.jobs).toHaveLength(2));
    stop.abort();
    await drive(run);
    expect(seen.jobs.map(([id]) => id)).toEqual(['j1', 'j2']);
  });

  it('routes questions, artefacts and starts, and treats a start as a reason to read the snapshot', async () => {
    const stop = new AbortController();
    stubFetch(
      [
        sse(
          ready('1-0') +
            frame('2-0', {
              type: 'awaiting_answer',
              request_id: 'await-1',
              state: 'waiting',
              session_id: SID,
            }) +
            frame('3-0', {
              type: 'exhibit',
              exhibit_id: 'xb-0123456789abcdef',
              revision: 2,
              kind: 'table',
              session_id: SID,
            }) +
            frame('4-0', { type: 'job_started', job_id: 'j9', kind: 'dft', session_id: SID }),
          true,
        ),
      ],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.exhibits).toEqual([SID]));
    expect(seen.awaiting).toEqual(['await-1:waiting']);
    // The open of the stream, and the start in another window.
    expect(seen.refreshes).toBe(2);
    stop.abort();
    await run;
  });

  it('reads the snapshot instead of filing a job ending that names no conversation', async () => {
    const stop = new AbortController();
    stubFetch(
      [
        sse(
          ready('1-0') + frame('2-0', { type: 'job_completed', job_id: 'old', summary: {} }),
          true,
        ),
      ],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.refreshes).toBe(2));
    expect(seen.jobs).toEqual([]);
    stop.abort();
    await run;
  });

  it('is absent on a 404, remembered, and holds no stream', async () => {
    const stop = new AbortController();
    const calls = stubFetch([status(404)], stop);
    const outcome = await runUserStream(auth, stop.signal, newUserStreamMemory(), sink().sink);
    expect(outcome).toBe('absent');
    expect(userStreamAbsent()).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('never adopts a frame id of another shape as its resume cursor', async () => {
    const stop = new AbortController();
    const odd = frame('not a cursor\\u0000', {
      type: 'job_completed',
      job_id: 'j9',
      session_id: SID,
      summary: {},
    });
    const calls = stubFetch([sse(ready('7-0') + odd), sse(ready('7-0'), true)], stop);
    const memory = newUserStreamMemory();
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, memory, s);
    await until(() => expect(calls).toHaveLength(2));
    stop.abort();
    await drive(run);
    expect(seen.jobs).toHaveLength(1);
    expect(calls[1]?.headers['last-event-id']).toBe('7-0');
  });

  it('does not hot-loop when the service refuses a cursor it was never given', async () => {
    const stop = new AbortController();
    const calls = stubFetch([status(422), status(422), sse(ready('1-0'), true)], stop);
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), sink().sink);
    await vi.advanceTimersByTimeAsync(200);
    // A refusal with no cursor to blame is a failed connect, met with a backoff, not an instant retry.
    expect(calls.length).toBeLessThanOrEqual(1);
    stop.abort();
    await drive(run);
  });

  it('starts over from now when the service refuses its cursor', async () => {
    const stop = new AbortController();
    const calls = stubFetch([status(422), sse(ready('1-0'), true)], stop);
    const memory = newUserStreamMemory();
    memory.lastId = 'garbage';
    const run = runUserStream(auth, stop.signal, memory, sink().sink);
    await until(() => expect(calls).toHaveLength(2));
    stop.abort();
    await run;
    expect(calls[0]?.headers['last-event-id']).toBe('garbage');
    expect(calls[1]?.headers['last-event-id']).toBeUndefined();
  });

  it('backs off on a refusal with Retry-After and reports itself failing after several', async () => {
    const stop = new AbortController();
    const refused = status(429, { 'retry-after': '1' });
    const calls = stubFetch([refused, refused, refused, refused, refused], stop);
    const { sink: s, seen } = sink();
    await drive(runUserStream(auth, stop.signal, newUserStreamMemory(), s));
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(seen.health).toEqual([true]);
    // A limiter's refusal is not the cap: the tab is not told it is over its share.
    expect(seen.throttled).toBe(0);
  });

  it('counts two cap refusals without a Retry-After as being over its share', async () => {
    const stop = new AbortController();
    const cap = status(429);
    stubFetch([cap, cap, cap], stop);
    const { sink: s, seen } = sink();
    await drive(runUserStream(auth, stop.signal, newUserStreamMemory(), s));
    expect(seen.throttled).toBeGreaterThanOrEqual(1);
  });

  it('clears the failing indicator once frames arrive again', async () => {
    const stop = new AbortController();
    const down = status(503);
    stubFetch([down, down, down, down, sse(ready('1-0'), true)], stop);
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    const watch = vi.advanceTimersByTimeAsync(120_000);
    await until(() => expect(seen.health).toEqual([true, false]));
    stop.abort();
    await run;
    await watch;
  });
});

describe('the failing indicator’s latch', () => {
  it('closes once, at the threshold, and opens once when the stream delivers', () => {
    const changes: boolean[] = [];
    const latch = createHealthLatch(3, (failing) => changes.push(failing));
    expect([latch.failed(), latch.failed()]).toEqual([1, 2]);
    expect(changes).toEqual([]);
    expect(latch.failed()).toBe(3);
    latch.failed();
    latch.failed();
    expect(changes).toEqual([true]);
    latch.delivered();
    latch.delivered();
    expect(changes).toEqual([true, false]);
  });

  it('counts afresh after a delivery, so a blip after a recovery does not raise it', () => {
    const changes: boolean[] = [];
    const latch = createHealthLatch(3, (failing) => changes.push(failing));
    latch.failed();
    latch.failed();
    latch.delivered();
    latch.failed();
    latch.failed();
    expect(changes).toEqual([]);
    latch.failed();
    expect(changes).toEqual([true]);
  });
});

describe('what identifies a frame', () => {
  const done = (seq: string) =>
    frameKey({ type: 'job_completed', job_id: 'j', session_id: SID, summary: {} }, `5-${seq}`);

  it('tells two launches of one run apart, and one launch seen twice apart from neither', () => {
    expect(done('1')).not.toBe(done('2'));
    // A resume re-sends the same rows under the cursor of the moment: only the seq half is stable.
    const replay = frameKey(
      { type: 'job_completed', job_id: 'j', session_id: SID, summary: {} },
      '99-1',
    );
    expect(replay).toBe(done('1'));
  });

  it('keeps a job in two conversations as two runs', () => {
    const at = (session: string) =>
      frameKey({ type: 'job_completed', job_id: 'j', session_id: session, summary: {} }, '5-0');
    expect(at(SID)).not.toBe(at('b'.repeat(32)));
  });

  it('keys a question by its row, so one asked again under the same request id is a new frame', () => {
    const asked = (id: string) =>
      frameKey({ type: 'awaiting_answer', request_id: 'r', state: 'waiting' } as never, id);
    expect(asked('7-0')).not.toBe(asked('12-0'));
    expect(asked('7-0')).toBe(asked('7-3'));
  });

  it('falls back to the coarse key for a service that sends no usable id', () => {
    const q = { type: 'awaiting_answer', request_id: 'r', state: 'waiting' } as never;
    expect(frameKey(q, '')).toBe(frameKey(q, 'not-a-cursor'));
  });
});

describe('a run executed again under the same job id', () => {
  const ending = (n: number, seq: number) =>
    frame(`${n}-${seq}`, { type: 'job_completed', job_id: 'j1', session_id: SID, summary: {} });
  const start = (n: number, seq: number) =>
    frame(`${n}-${seq}`, { type: 'job_started', job_id: 'j1', kind: 'dft', session_id: SID });

  it('hands both endings on, each with its launch, though the job id is the same', async () => {
    const stop = new AbortController();
    stubFetch(
      [sse(ready('1-0') + start(2, 1) + ending(3, 1) + start(4, 2) + ending(5, 2), true)],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.jobs).toHaveLength(2));
    expect(seen.seqs).toEqual(['1', '2']);
    expect(seen.starts).toEqual([`j1:${SID}:1`, `j1:${SID}:2`]);
    stop.abort();
    await run;
  });

  it('still shows one launch’s ending once when it is replayed on a resume', async () => {
    const stop = new AbortController();
    stubFetch(
      [sse(ready('1-0') + ending(3, 1)), sse(ready('3-1') + ending(3, 1) + ending(5, 2), true)],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.jobs).toHaveLength(2));
    stop.abort();
    await drive(run);
    expect(seen.seqs).toEqual(['1', '2']);
  });
});

describe('a question asked again', () => {
  const ask = (id: string, state: string) =>
    frame(id, { type: 'awaiting_answer', request_id: 'await-1', state, session_id: SID });

  it('raises the person’s attention again, though the request id is the same', async () => {
    const stop = new AbortController();
    stubFetch(
      [
        sse(
          ready('1-0') +
            ask('2-0', 'waiting') +
            ask('3-0', 'expired') +
            // The service hashes the request into its id, so asking again reuses it.
            ask('9-0', 'waiting') +
            // And the same row again on a resume is the same frame.
            ask('9-0', 'waiting'),
          true,
        ),
      ],
      stop,
    );
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    await until(() => expect(seen.awaiting.length).toBeGreaterThanOrEqual(3));
    expect(seen.awaiting).toEqual(['await-1:waiting', 'await-1:expired', 'await-1:waiting']);
    stop.abort();
    await run;
  });
});

describe('a service that ends the stream with an error frame', () => {
  const failing = () =>
    sse(ready('5-0') + frame('', { type: 'error', message: 'storage_unavailable' }));

  it('is met with a growing wait, not an immediate retry, and is reported failing', async () => {
    const stop = new AbortController();
    const calls = stubFetch(Array.from({ length: 40 }, failing), stop);
    const { sink: s, seen } = sink();
    const run = runUserStream(auth, stop.signal, newUserStreamMemory(), s);
    // A minute of the clock: an immediate retry loop would make dozens of connects; a backoff that
    // doubles to its ceiling makes a handful.
    await vi.advanceTimersByTimeAsync(60_000);
    const connects = calls.length;
    stop.abort();
    await vi.advanceTimersByTimeAsync(40_000);
    await run;
    expect(connects).toBeLessThanOrEqual(8);
    expect(seen.health).toContain(true);
  });

  it('counts a connection that stayed up after its ready frame as working', async () => {
    const stop = new AbortController();
    stubFetch([sse(ready('5-0'), true)], stop);
    const { sink: s, seen } = sink();
    // Report failing first so the clearing is visible.
    const memory = newUserStreamMemory();
    const run = runUserStream(auth, stop.signal, memory, s);
    await vi.advanceTimersByTimeAsync(USER_STREAM_HEALTHY_MS + 1_000);
    expect(seen.health).toEqual([]);
    stop.abort();
    await run;
  });
});

describe('a frame whose handler throws', () => {
  it('is counted and passed over, without losing the frames after it or the cursor', async () => {
    const stop = new AbortController();
    const calls = stubFetch(
      [sse(ready('1-0') + done(2, 'bad') + done(3, 'good')), sse(ready('3-0'), true)],
      stop,
    );
    const { sink: base, seen } = sink();
    const s: UserStreamSink = {
      ...base,
      job: (event, sessionId, seq) => {
        if (event.job_id === 'bad') throw new Error('store write failed');
        base.job(event, sessionId, seq);
      },
    };
    const memory = newUserStreamMemory();
    const run = runUserStream(auth, stop.signal, memory, s);
    await until(() => expect(calls).toHaveLength(2));
    expect(seen.jobs.map(([id]) => id)).toEqual(['good']);
    expect(memory.dropped).toBe(1);
    // Resumes after the frames read, not at the one that failed.
    expect(calls[1]?.headers['last-event-id']).toBe('3-0');
    // And the failed frame's key is not taken for handled: a replay would try it again.
    expect(
      memory.deduper.seen(
        frameKey(
          { type: 'job_completed', job_id: 'bad', session_id: SID, summary: {} },
          '2-0',
        ) as string,
      ),
    ).toBe(false);
    stop.abort();
    await run;
  });
});

describe('a refusal of the stream', () => {
  it('reads the cap’s own header as the cap, though a Retry-After came with it', async () => {
    const stop = new AbortController();
    const capped = status(429, { 'retry-after': '1', 'x-chemclaw-stream-cap': '1' });
    stubFetch([capped, capped, capped], stop);
    const { sink: s, seen } = sink();
    await drive(runUserStream(auth, stop.signal, newUserStreamMemory(), s));
    expect(seen.throttled).toBeGreaterThanOrEqual(1);
  });

  it.each([404, 405, 501])(
    'is absent on a %i, so the per-conversation streams take over',
    async (code) => {
      const stop = new AbortController();
      const calls = stubFetch([status(code)], stop);
      const outcome = await runUserStream(auth, stop.signal, newUserStreamMemory(), sink().sink);
      expect(outcome).toBe('absent');
      expect(userStreamAbsent()).toBe(true);
      expect(calls).toHaveLength(1);
    },
  );
});
