/**
 * Several conversations answering at once. Turn, lock and banner state is per conversation: two
 * live streams that do not touch each other, a banner that belongs to the conversation it came
 * from, a message the user cap turned away being held and re-sent, an order that holds while both
 * stream.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { persistedSlice, useChatStore } from '../src/state/chatStore.ts';
import { sendMessage, stopTurn } from '../src/state/sendMessage.ts';
import { cancelHeldSend } from '../src/state/heldSends.ts';
import { registerAnnouncer } from '../src/state/announce.ts';
import { MAX_PARALLEL_TURNS, composerLockFor, runningTurnCount } from '../src/state/turns.ts';
import { visibleConversationIds } from '../src/state/search.ts';
import { normalizeEvent } from '../shared/events.ts';
import { errorFromEvent } from '../src/api/errors.ts';
import { TopBar } from '../src/components/TopBar.tsx';
import { logger } from '../src/lib/logger.ts';
import type { AuthProvider } from '../src/auth/types.ts';
import type { Conversation } from '../src/state/types.ts';
import { stubFetch } from './helpers.ts';

const resetSession = vi.fn();
vi.mock('../src/state/sendMessage.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/state/sendMessage.ts')>()),
  resetSession: (...args: unknown[]) => resetSession(...args),
}));

vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({
    auth: { getAccessToken: async () => null, mode: 'dev', account: null },
    ready: true,
    refresh: () => undefined,
  }),
  useIsReviewer: () => false,
}));

const auth: AuthProvider = {
  mode: 'dev',
  account: null,
  getAccessToken: async () => null,
  login: async () => undefined,
  logout: async () => undefined,
  handleUnauthorized: async () => false,
};

const enc = new TextEncoder();
const frame = (event: Record<string, unknown>): Uint8Array =>
  enc.encode(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
const answer = (text: string): Record<string, unknown> => ({
  type: 'answer',
  text,
  confidence: 0.9,
  review_required: false,
  unsupported_claims: [],
  verified_by: 'citation-gate',
  checks_run: ['verifier'],
  challenged: false,
  review_hold_id: null,
});
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** A service with one open stream per session that the test writes into by hand. */
function service(options: { capAfter?: number } = {}) {
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const asked: string[] = [];
  const stops: string[] = [];
  let minted = 0;
  let refuse = options.capAfter !== undefined;
  const stub = stubFetch((url, init) => {
    if (url.endsWith('/sessions') && init?.method === 'POST') {
      minted += 1;
      return json(200, { session_id: String(minted).padStart(32, '0') });
    }
    const session = /sessions\/([0-9a-f]{32})/.exec(url)?.[1] ?? '';
    if (url.endsWith('/turn/stop')) {
      stops.push(session);
      // The service ends the turn it was told to stop, and with it the stream.
      streams.get(session)?.close();
      return json(200, { stopped: true, deferred: false });
    }
    if (url.endsWith('/messages') && init?.method === 'POST') {
      asked.push(session);
      if (refuse && asked.length > (options.capAfter ?? 0)) {
        return json(
          429,
          { detail: 'too many concurrent turns for this user; wait for one to finish' },
          { 'retry-after': '1' },
        );
      }
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.set(session, controller);
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }
    return json(404, { detail: 'unexpected' });
  });
  return {
    asked,
    stops,
    streams,
    stub,
    lift: () => {
      refuse = false;
    },
    write: (session: string, event: Record<string, unknown>) =>
      streams.get(session)?.enqueue(frame(event)),
    finish: (session: string, text: string) => {
      streams.get(session)?.enqueue(frame(answer(text)));
      streams.get(session)?.close();
    },
  };
}

let restore: (() => void) | null = null;

const reset = (): void => {
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    drafts: {},
    turns: {},
    budgetLocked: {},
    accountLock: false,
    heldSends: {},
    banners: {},
    accountBanner: null,
    jobFeed: [],
  });
};

const messagesOf = (id: string) => useChatStore.getState().conversations[id]?.messages ?? [];
const assistantOf = (id: string) => {
  const last = messagesOf(id).at(-1);
  if (last?.role !== 'assistant') throw new Error('no assistant message');
  return last;
};
const sessionOf = (id: string) => useChatStore.getState().conversations[id]?.sessionId ?? '';

beforeEach(() => {
  reset();
  resetSession.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  for (const turn of Object.values(useChatStore.getState().turns)) turn.abort.abort();
  restore?.();
  restore = null;
  vi.restoreAllMocks();
});

describe('two turns at once', () => {
  it('interleave their tokens without crossing, and each ends on its own', async () => {
    const svc = service();
    restore = svc.stub.restore;
    const a = useChatStore.getState().createConversation();
    const b = useChatStore.getState().createConversation();

    const first = sendMessage({ conversationId: a, text: 'about A', auth });
    const second = sendMessage({ conversationId: b, text: 'about B', auth });
    await vi.waitFor(() => expect(svc.streams.size).toBe(2));
    expect(runningTurnCount(useChatStore.getState())).toBe(2);

    svc.write(sessionOf(a), { type: 'token', text: 'alpha ', agent: '' });
    svc.write(sessionOf(b), { type: 'token', text: 'beta ', agent: '' });
    svc.write(sessionOf(a), { type: 'token', text: 'one', agent: '' });
    await vi.waitFor(() => {
      expect(assistantOf(a).streamedText).toBe('alpha one');
      expect(assistantOf(b).streamedText).toBe('beta ');
    });

    // A ends while B is still going: B's slot and message are untouched.
    svc.finish(sessionOf(a), 'alpha one');
    await first;
    expect(assistantOf(a).status).toBe('done');
    expect(assistantOf(b).status).toBe('streaming');
    expect(Object.keys(useChatStore.getState().turns)).toEqual([b]);

    svc.write(sessionOf(b), { type: 'token', text: 'two', agent: '' });
    svc.finish(sessionOf(b), 'beta two');
    await second;
    expect(assistantOf(b).finalText).toBe('beta two');
    expect(useChatStore.getState().turns).toEqual({});
  });

  it('stops one and leaves the other answering', async () => {
    const svc = service();
    restore = svc.stub.restore;
    const a = useChatStore.getState().createConversation();
    const b = useChatStore.getState().createConversation();
    const first = sendMessage({ conversationId: a, text: 'A', auth });
    const second = sendMessage({ conversationId: b, text: 'B', auth });
    await vi.waitFor(() => expect(svc.streams.size).toBe(2));

    const sessionA = sessionOf(a);
    stopTurn(a);
    await first;
    expect(svc.stops).toEqual([sessionA]);
    expect(assistantOf(a).status).toBe('aborted');
    expect(assistantOf(b).status).toBe('streaming');

    svc.finish(sessionOf(b), 'still here');
    await second;
    expect(assistantOf(b).finalText).toBe('still here');
  });

  it('stamps each turn’s log lines with its own session', async () => {
    // The log ring outlives a test: only entries written from here on are this test's.
    const earlier = new Set(logger.snapshot());
    const svc = service();
    restore = svc.stub.restore;
    const a = useChatStore.getState().createConversation();
    const b = useChatStore.getState().createConversation();
    const first = sendMessage({ conversationId: a, text: 'A', auth });
    const second = sendMessage({ conversationId: b, text: 'B', auth });
    await vi.waitFor(() => expect(svc.streams.size).toBe(2));
    const sessionA = sessionOf(a);
    const sessionB = sessionOf(b);

    svc.finish(sessionA, 'a');
    svc.finish(sessionB, 'b');
    await Promise.all([first, second]);

    const timings = logger
      .snapshot()
      .filter((entry) => !earlier.has(entry) && entry.message === 'turn.timing');
    expect(new Set(timings.map((entry) => entry.sessionId))).toEqual(new Set([sessionA, sessionB]));
  });
});

describe('the per-user turn cap', () => {
  it('holds the fifth message instead of refusing it, and sends it when a slot frees', async () => {
    const svc = service();
    restore = svc.stub.restore;
    const ids = Array.from({ length: MAX_PARALLEL_TURNS + 1 }, () =>
      useChatStore.getState().createConversation(),
    );
    const running = ids
      .slice(0, MAX_PARALLEL_TURNS)
      .map((id) => sendMessage({ conversationId: id, text: `q ${id}`, auth }));
    await vi.waitFor(() => expect(svc.streams.size).toBe(MAX_PARALLEL_TURNS));

    const waiting = ids[MAX_PARALLEL_TURNS] as string;
    await sendMessage({ conversationId: waiting, text: 'the fifth', auth });

    // Held without asking: no request, no bubble, and the composer says why.
    expect(svc.asked).toHaveLength(MAX_PARALLEL_TURNS);
    expect(messagesOf(waiting)).toHaveLength(0);
    expect(useChatStore.getState().heldSends[waiting]?.text).toBe('the fifth');

    // One of the four ends: the held message goes out by itself.
    const freed = ids[0] as string;
    svc.finish(sessionOf(freed), 'done');
    await vi.waitFor(() => expect(svc.asked).toHaveLength(MAX_PARALLEL_TURNS + 1));
    expect(useChatStore.getState().heldSends).toEqual({});
    expect(messagesOf(waiting).find((m) => m.role === 'user')).toMatchObject({ text: 'the fifth' });

    for (const id of ids.slice(1)) svc.finish(sessionOf(id), 'ok');
    await Promise.all(running);
    await vi.waitFor(() => expect(useChatStore.getState().turns).toEqual({}));
  });

  it('takes a 429 for the cap out of the transcript, holds it, and sends it after Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const svc = service({ capAfter: 0 });
    restore = svc.stub.restore;
    const id = useChatStore.getState().createConversation();

    await sendMessage({ conversationId: id, text: 'refused first', auth });

    // The question is not left behind as a failed bubble that a re-send would then duplicate.
    expect(messagesOf(id)).toHaveLength(0);
    expect(useChatStore.getState().conversations[id]?.title).toBe('New conversation');
    const held = useChatStore.getState().heldSends[id];
    expect(held?.text).toBe('refused first');
    expect(held?.attempts).toBe(1);
    // The service's `Retry-After` is a floor on the wait.
    expect((held?.retryAt ?? 0) - Date.now()).toBeGreaterThan(500);
    expect(useChatStore.getState().banners[id]).toBeUndefined();

    svc.lift();
    // The wait is the larger of Retry-After and the first backoff step (one to two seconds).
    await vi.advanceTimersByTimeAsync(2_100);
    expect(svc.asked).toHaveLength(2);
    expect(messagesOf(id).filter((m) => m.role === 'user')).toHaveLength(1);
    svc.finish(sessionOf(id), 'finally');
    await vi.waitFor(() => expect(assistantOf(id).status).toBe('done'));
  });

  it('hands a cancelled message back to the box', async () => {
    const svc = service({ capAfter: 0 });
    restore = svc.stub.restore;
    const id = useChatStore.getState().createConversation();
    await sendMessage({ conversationId: id, text: 'never mind', auth });
    expect(useChatStore.getState().heldSends[id]).toBeDefined();

    cancelHeldSend(id);

    expect(useChatStore.getState().heldSends).toEqual({});
    expect(useChatStore.getState().drafts[id]).toBe('never mind');
  });

  it('writes a held message into the draft that survives a reload', () => {
    const id = useChatStore.getState().createConversation();
    useChatStore
      .getState()
      .setHeldSend(id, { text: 'held words', since: 1, retryAt: null, attempts: 0 });

    const persisted = persistedSlice(useChatStore.getState());

    expect((persisted as { drafts: Record<string, string> }).drafts[id]).toBe('held words');
  });

  it('refuses a second message in a conversation that already has one held', async () => {
    const id = useChatStore.getState().createConversation();
    useChatStore
      .getState()
      .setHeldSend(id, { text: 'first', since: 1, retryAt: null, attempts: 0 });
    const svc = service();
    restore = svc.stub.restore;

    await sendMessage({ conversationId: id, text: 'second', auth });

    expect(svc.asked).toHaveLength(0);
    expect(useChatStore.getState().heldSends[id]?.text).toBe('first');
  });
});

describe('budgets', () => {
  it('locks the conversation that hit it, and the account once a second does', () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();

    store.lockBudget(a);
    expect(composerLockFor(useChatStore.getState(), a)).toBe('budget_exhausted');
    expect(composerLockFor(useChatStore.getState(), b)).toBe(false);

    store.lockBudget(b);
    expect(useChatStore.getState().accountLock).toBe('budget_exhausted');
    expect(
      composerLockFor(useChatStore.getState(), useChatStore.getState().createConversation()),
    ).toBe('budget_exhausted');
  });

  it('believes an explicit scope from the service', () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    store.lockBudget(a, 'session');
    store.lockBudget(b, 'session');
    expect(useChatStore.getState().accountLock).toBe(false);
    store.lockBudget(a, 'account');
    expect(useChatStore.getState().accountLock).toBe('budget_exhausted');
  });
});

describe('the scope an error frame names', () => {
  const frame = { type: 'error', code: 'budget_exhausted', message: 'spent', retryable: false };

  it('is read when the service sends it, and ignored when it is missing or unknown', () => {
    const scopeOf = (extra: object): unknown => {
      const event = normalizeEvent({ ...frame, ...extra });
      return event?.type === 'error' ? errorFromEvent(event).budgetScope : 'not an error';
    };
    expect(scopeOf({ scope: 'session' })).toBe('session');
    expect(scopeOf({ scope: 'account' })).toBe('account');
    expect(scopeOf({})).toBeUndefined();
    expect(scopeOf({ scope: 'planet' })).toBeUndefined();
  });
});

describe('banners', () => {
  beforeEach(() => {
    // The bar probes the service's health on mount; nothing here is about that.
    restore = stubFetch(() => json(200, { ok: true })).restore;
  });

  const renderBar = () =>
    render(
      <MemoryRouter>
        <TopBar />
      </MemoryRouter>,
    );

  it('shows a conversation’s failure only while that conversation is on screen', async () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    store.setBanner({ kind: 'error', text: 'B failed in the background', action: 'reset' }, b);
    store.selectConversation(a);
    store.setScreen(a);

    renderBar();
    expect(screen.queryByText('B failed in the background')).toBeNull();

    await act(async () => {
      useChatStore.getState().selectConversation(b);
      useChatStore.getState().setScreen(b);
    });
    expect(screen.getByText('B failed in the background')).toBeTruthy();
  });

  it('resets the session of the conversation the banner belongs to', async () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    store.setBanner({ kind: 'error', text: 'B is wedged', action: 'reset' }, b);
    store.selectConversation(b);
    store.setScreen(b);

    renderBar();
    await act(async () => screen.getByRole('button', { name: 'Start a fresh session' }).click());

    expect(resetSession).toHaveBeenCalledTimes(1);
    expect(resetSession.mock.calls[0]?.[0]).toBe(b);
    expect(resetSession.mock.calls[0]?.[0]).not.toBe(a);
  });

  it('counts a wait down from its deadline, however long the banner was out of sight', async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    try {
      const store = useChatStore.getState();
      const a = store.createConversation();
      const b = store.createConversation();
      store.setBanner({ kind: 'warn', text: 'Slow down.', retryAfterSeconds: 90 }, a);
      store.selectConversation(a);
      store.setScreen(a);
      const first = renderBar();
      expect(screen.getByText('90s')).toBeTruthy();
      first.unmount();

      // Away in another conversation for a minute, then back: 30 s are left, not 90.
      await act(async () => {
        useChatStore.getState().selectConversation(b);
        vi.advanceTimersByTime(60_000);
        useChatStore.getState().selectConversation(a);
      });
      renderBar();
      expect(screen.getByText('30s')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('dismisses only the banner it shows', async () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    store.setBanner({ kind: 'warn', text: 'about A' }, a);
    store.setBanner({ kind: 'warn', text: 'about B' }, b);
    store.selectConversation(a);
    store.setScreen(a);

    renderBar();
    await act(async () => screen.getByRole('button', { name: 'Dismiss' }).click());

    expect(useChatStore.getState().banners[a]).toBeUndefined();
    expect(useChatStore.getState().banners[b]?.text).toBe('about B');
  });

  it('keeps a background turn’s failure out of the conversation on screen', async () => {
    const svc = service();
    restore = svc.stub.restore;
    const a = useChatStore.getState().createConversation();
    const b = useChatStore.getState().createConversation();
    useChatStore.getState().selectConversation(a);

    const background = sendMessage({ conversationId: b, text: 'B', auth });
    await vi.waitFor(() => expect(svc.streams.size).toBe(1));
    svc.streams.get(sessionOf(b))?.enqueue(
      frame({
        type: 'error',
        code: 'internal',
        message: 'the tool host is unreachable',
        retryable: false,
        correlation_id: 'c-b',
      }),
    );
    await background;

    expect(useChatStore.getState().banners[b]?.text).toContain('the tool host is unreachable');
    expect(useChatStore.getState().banners[a]).toBeUndefined();
    expect(useChatStore.getState().accountBanner).toBeNull();
  });
});

describe('announcements', () => {
  it('says progress for the conversation on screen only, and the end of an off-screen answer by name', async () => {
    const said: string[] = [];
    const dispose = registerAnnouncer((m) => said.push(m));
    try {
      const svc = service();
      restore = svc.stub.restore;
      const a = useChatStore.getState().createConversation();
      const b = useChatStore.getState().createConversation();
      useChatStore.getState().selectConversation(a);

      const background = sendMessage({ conversationId: b, text: 'Ligand screen', auth });
      await vi.waitFor(() => expect(svc.streams.size).toBe(1));
      svc.write(sessionOf(b), { type: 'queued', position: 0, ticket: null });
      svc.finish(sessionOf(b), 'a long answer to a question');
      await background;

      expect(said).toEqual(['Answer ready in Ligand screen.']);
    } finally {
      dispose();
    }
  });
});

describe('the sidebar order', () => {
  it('stays put while two conversations stream', () => {
    const store = useChatStore.getState();
    const older = store.createConversation();
    const a = store.createConversation();
    const b = store.createConversation();
    for (const id of [older, a, b]) store.appendUserMessage(id, `question ${id}`);
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        [older]: { ...(s.conversations[older] as Conversation), lastActivityAt: 1 },
        [a]: { ...(s.conversations[a] as Conversation), lastActivityAt: 100 },
        [b]: { ...(s.conversations[b] as Conversation), lastActivityAt: 200 },
      },
    }));
    const ma = store.startAssistantMessage(a);
    const mb = store.startAssistantMessage(b);
    const before = visibleConversationIds(useChatStore.getState(), '');

    for (let i = 0; i < 20; i += 1) {
      // Each flush bumps `updatedAt`, alternately; ordering by it would swap the two rows every frame.
      store.appendTokens(i % 2 === 0 ? a : b, i % 2 === 0 ? ma : mb, 'x');
      expect(visibleConversationIds(useChatStore.getState(), '')).toEqual(before);
    }
    expect(before).toEqual([b, a, older]);
  });

  it('does not move when a conversation is only read', () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    const before = visibleConversationIds(useChatStore.getState(), '');
    const updatedAt = useChatStore.getState().conversations[a]?.updatedAt;

    store.markViewed(a, Date.now() + 5_000);

    expect(visibleConversationIds(useChatStore.getState(), '')).toEqual(before);
    // Reading is not content: the cross-tab merge compares `updatedAt` for content.
    expect(useChatStore.getState().conversations[a]?.updatedAt).toBe(updatedAt);
    expect(before).toContain(b);
  });
});
