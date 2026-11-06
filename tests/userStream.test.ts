/**
 * The per-user event stream (`GET /events`): what is asked, what resumes, what is read again, and
 * what a repeated frame costs. Driven by `runUserStream` against a stubbed `fetch`, so the cursor
 * and the reconnects are exactly what a browser would send.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthProvider } from '../src/auth/types.ts';
import {
  createDeduper,
  frameKey,
  newUserStreamMemory,
  resetUserStreamProbe,
  runUserStream,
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

/** A reconnect waits out a backoff of one to two seconds, which fake timers advance in real time. */
const WAIT_MS = 8_000;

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
  awaiting: string[];
  exhibits: string[];
  refreshes: number;
  health: boolean[];
  throttled: number;
}

function sink(): { sink: UserStreamSink; seen: Seen } {
  const seen: Seen = {
    jobs: [],
    awaiting: [],
    exhibits: [],
    refreshes: 0,
    health: [],
    throttled: 0,
  };
  return {
    seen,
    sink: {
      job: (event, sessionId) => seen.jobs.push([event.job_id, sessionId]),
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
  vi.useFakeTimers({ shouldAdvanceTime: true });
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
    await vi.waitFor(() => expect(memory.lastId).toBe('7-0'), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(seen.jobs).toHaveLength(2), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: WAIT_MS });
    await vi.waitFor(() => expect(memory.lastId).toBe('3-0'), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(seen.jobs).toHaveLength(2), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(seen.exhibits).toEqual([SID]), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(seen.refreshes).toBe(2), { timeout: WAIT_MS });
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

  it('starts over from now when the service refuses its cursor', async () => {
    const stop = new AbortController();
    const calls = stubFetch([status(422), sse(ready('1-0'), true)], stop);
    const memory = newUserStreamMemory();
    memory.lastId = 'garbage';
    const run = runUserStream(auth, stop.signal, memory, sink().sink);
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: WAIT_MS });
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
    await vi.waitFor(() => expect(seen.health).toEqual([true, false]), { timeout: WAIT_MS });
    stop.abort();
    await run;
    await watch;
  });
});
