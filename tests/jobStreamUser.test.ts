/**
 * Which streams the leader tab holds: the one per-user stream when the service has it, and one per
 * conversation when it does not. The per-conversation behaviour itself is in the `jobStream*` files
 * (they mark the user stream absent); this file is the choice between the two and what the user
 * stream hands the store.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useChatStore } from '../src/state/chatStore.ts';
import { useJobStreams } from '../src/hooks/useJobStreams.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import { resetUserStreamProbe } from '../src/state/userStream.ts';
import type { AuthProvider } from '../src/auth/types.ts';

const auth: AuthProvider = {
  mode: 'dev',
  account: null,
  getAccessToken: async () => null,
  login: async () => undefined,
  logout: async () => undefined,
  handleUnauthorized: async () => false,
};

const refresh = vi.fn(() => Promise.resolve({ state: 'absent' as const }));
vi.mock('../src/state/activitySync.ts', () => ({
  refreshActivity: () => refresh(),
  setActivityShare: () => undefined,
  adoptSharedActivity: () => undefined,
}));
vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({ auth, ready: true, revision: 0, refresh: () => {} }),
}));

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);

const sse = (text: string, signal?: AbortSignal): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
        signal?.addEventListener('abort', () =>
          controller.error(new DOMException('x', 'AbortError')),
        );
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

let requested: string[] = [];
let original: typeof fetch;

/** `onUser` answers `GET /events`; every per-conversation stream is held open and silent. */
function serve(onUser: (init?: RequestInit) => Response): void {
  requested = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    requested.push(String(url).replace(/^.*\/api/, ''));
    // The registry has no record of it, which is what an ending with nothing to add is read as.
    if (/\/jobs\//.test(String(url))) {
      return Promise.resolve(new Response('{}', { status: 404 }));
    }
    if (/\/events$/.test(String(url)) && !/sessions\//.test(String(url))) {
      return Promise.resolve(onUser(init));
    }
    return Promise.resolve(sse(': open\n\n', init?.signal ?? undefined));
  }) as typeof fetch;
}

function watchThree(): void {
  const conversation = (id: string, session: string, updatedAt: number) =>
    ({
      id,
      sessionId: session,
      title: id,
      messages: [{ id: `m-${id}`, role: 'user', text: 'hi' }],
      updatedAt,
    }) as never;
  useChatStore.setState({
    conversations: {
      c1: conversation('c1', A, 3),
      c2: conversation('c2', B, 2),
      c3: conversation('c3', C, 1),
    },
    activeId: 'c1',
    jobStreamsThrottled: false,
    jobStreamsFailing: [],
    jobFeed: [],
    awaiting: [],
  });
}

beforeEach(() => {
  original = globalThis.fetch;
  resetUserStreamProbe();
  refresh.mockClear();
  useKnownJobs.getState().clear();
  watchThree();
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = original;
  resetUserStreamProbe();
});

/** Timers the hook sets itself (debounces, backoffs) run on the test's clock; the rest stay real. */
const ownClock = (): void => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

describe('a service with the user stream', () => {
  it('holds that one stream and no per-conversation stream', async () => {
    serve((init) =>
      sse(
        'id: 5-0\nevent: stream_ready\ndata: {"type":"stream_ready","cursor":"5-0"}\n\n',
        init?.signal ?? undefined,
      ),
    );
    ownClock();
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(requested.some((r) => r === '/events')).toBe(true));
    await vi.advanceTimersByTimeAsync(300);
    // Three conversations are watchable and none has a stream of its own.
    expect(requested.filter((r) => r.startsWith('/sessions/'))).toEqual([]);
    unmount();
  });

  it('files a job ending under the conversation its frame names, and a question under its own', async () => {
    const frames =
      'id: 5-0\nevent: stream_ready\ndata: {"type":"stream_ready","cursor":"5-0"}\n\n' +
      `id: 6-0\nevent: job_completed\ndata: ${JSON.stringify({ type: 'job_completed', job_id: 'j1', session_id: B, summary: {} })}\n\n` +
      `id: 7-0\nevent: awaiting_answer\ndata: ${JSON.stringify({ type: 'awaiting_answer', request_id: 'await-9', state: 'waiting', session_id: C })}\n\n`;
    serve((init) => sse(frames, init?.signal ?? undefined));
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(useChatStore.getState().jobFeed).toHaveLength(1));
    const [item] = useChatStore.getState().jobFeed;
    expect(item).toMatchObject({ sessionId: B, conversationId: 'c2' });
    expect(useChatStore.getState().awaiting).toEqual(['await-9']);
    // And which conversation the question is in, for the sidebar.
    expect(useKnownJobs.getState().awaitingRequests).toEqual({
      'await-9': { sessionId: C, at: expect.any(Number) },
    });
    unmount();
  });

  it('asks the snapshot again when a question opens, which is what drops one answered elsewhere', async () => {
    let push: (text: string) => void = () => undefined;
    serve(
      (init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(
                enc.encode(
                  'id: 5-0\nevent: stream_ready\ndata: {"type":"stream_ready","cursor":"5-0"}\n\n',
                ),
              );
              push = (text) => controller.enqueue(enc.encode(text));
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('x', 'AbortError')),
              );
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    ownClock();
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    // Let the takeover's own reads settle (the reconcile debounce), then count from here.
    await vi.advanceTimersByTimeAsync(1_200);
    const before = refresh.mock.calls.length;
    push(
      `id: 7-0\nevent: awaiting_answer\ndata: ${JSON.stringify({ type: 'awaiting_answer', request_id: 'await-9', state: 'waiting', session_id: C })}\n\n`,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh.mock.calls.length).toBeGreaterThan(before);
    unmount();
  });

  it('asks the registry about a run an earlier snapshot dropped, when the next one says it ended', async () => {
    // The poll's snapshot stopped listing the run as open and no ending frame came; the snapshot a
    // question's frame then triggers lists it as ended. The run is no longer in the known set, so
    // only its grace entry tells the takeover reconcile to ask.
    const open = (running: boolean) => ({
      jobId: 'dropped',
      sessionId: B,
      kind: 'calc',
      planStep: null,
      startedAt: 5,
      endedAt: running ? null : 10,
      running,
    });
    useKnownJobs.getState().ingestActivity({ sessions: [], generatedAt: null, jobs: [open(true)] });
    useKnownJobs.getState().ingestActivity({ sessions: [], generatedAt: null, jobs: [] });
    expect(useKnownJobs.getState().jobs).toEqual({});

    let push: (text: string) => void = () => undefined;
    serve(
      (init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(
                enc.encode(
                  'id: 5-0\nevent: stream_ready\ndata: {"type":"stream_ready","cursor":"5-0"}\n\n',
                ),
              );
              push = (text) => controller.enqueue(enc.encode(text));
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('x', 'AbortError')),
              );
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    ownClock();
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(1_200);
    refresh.mockResolvedValue({
      state: 'ok',
      activity: { sessions: [], generatedAt: null, jobs: [open(false)] },
    } as never);
    push(
      `id: 7-0\nevent: awaiting_answer\ndata: ${JSON.stringify({ type: 'awaiting_answer', request_id: 'await-9', state: 'waiting', session_id: C })}\n\n`,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requested.some((r) => r.startsWith('/jobs/dropped'))).toBe(true);
    unmount();
    refresh.mockResolvedValue({ state: 'absent' as const } as never);
  });

  it('reads the snapshot when the stream opens', async () => {
    serve((init) =>
      sse(
        'id: 5-0\nevent: stream_ready\ndata: {"type":"stream_ready","cursor":"5-0"}\n\n',
        init?.signal ?? undefined,
      ),
    );
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    unmount();
  });
});

describe('a service without the user stream', () => {
  it.each([404, 405, 501])(
    'falls back to one stream per conversation when the user stream answers %i, after asking once',
    async (code) => {
      serve(() => new Response('{"detail":"no"}', { status: code }));
      const { unmount } = renderHook(() => useJobStreams());
      await vi.waitFor(() =>
        expect(requested.filter((r) => /^\/sessions\/[0-9a-f]{32}\/events$/.test(r))).toHaveLength(
          3,
        ),
      );
      expect(requested.filter((r) => r === '/events')).toHaveLength(1);
      unmount();
    },
  );
});
