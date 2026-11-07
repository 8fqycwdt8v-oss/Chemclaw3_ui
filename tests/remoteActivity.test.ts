/**
 * Work the account does that this browser did not start: a turn running in another tab or on
 * another device, a question waiting in a conversation that is not on screen, and the snapshot
 * that says so.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readActivity } from '../src/api/activity.ts';
import { errorFromEvent, errorFromStatus } from '../src/api/errors.ts';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { conversationStatus, statusContext } from '../src/state/conversationStatus.ts';
import {
  ACTIVITY_POLL_FAST_MS,
  ACTIVITY_POLL_MS,
  activityGap,
  nudgeActivity,
  refreshActivity,
  resetActivitySync,
} from '../src/state/activitySync.ts';
import { remoteStateOf, useActivitySnapshot, useKnownJobs } from '../src/state/knownJobs.ts';
import { normalizeEvent } from '../shared/events.ts';

const SID = 'a'.repeat(32);
const auth = () => Promise.resolve(null);

const snapshot = (sessions: unknown[] = []) => ({
  since: '2026-11-05T10:00:00Z',
  generated_at: '2026-11-05T11:00:00Z',
  sessions,
});
const session = (over: Record<string, unknown>) => ({
  session_id: SID,
  owned: true,
  turn_running: false,
  queued: [],
  awaiting: 0,
  jobs_running: [],
  jobs_finished: [],
  ...over,
});

beforeEach(() => {
  useKnownJobs.getState().clear();
  useActivitySnapshot.setState({ result: null, at: 0 });
  resetActivitySync();
});
afterEach(() => vi.unstubAllGlobals());

function seedConversation(): string {
  const c = { ...newConversation(), sessionId: SID };
  useChatStore.setState({ conversations: { [c.id]: c }, order: [c.id], activeId: null, turns: {} });
  return c.id;
}

describe('a turn running somewhere else', () => {
  it('reads as answering in the sidebar, and stops when a later snapshot no longer says so', () => {
    const id = seedConversation();
    const statusNow = () =>
      conversationStatus(
        useChatStore.getState().conversations[id]!,
        statusContext(useChatStore.getState(), id, false),
      );
    expect(statusNow().state).toBe('idle');

    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ turn_running: true })]))!);
    expect(statusNow()).toMatchObject({ state: 'answering', line: 'Answering in another window' });

    // Replaced wholesale: a turn that ended elsewhere does not stay "answering" here.
    useKnownJobs.getState().ingestActivity(readActivity(snapshot([]))!);
    expect(statusNow().state).toBe('idle');
  });

  it('does not call a colleague’s turn in a shared conversation “another window”', () => {
    const id = seedConversation();
    useChatStore.getState().setMembership(id, { owner: 'dana' });
    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ turn_running: true })]))!);
    const status = conversationStatus(
      useChatStore.getState().conversations[id]!,
      statusContext(useChatStore.getState(), id, false),
    );
    expect(status).toMatchObject({ state: 'answering', line: 'Being answered' });
  });

  it('yields to this browser’s own turn for the conversation', () => {
    const id = seedConversation();
    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ turn_running: true })]))!);
    const ctx = statusContext(useChatStore.getState(), id, false);
    const status = conversationStatus(useChatStore.getState().conversations[id]!, {
      ...ctx,
      turn: { messageId: 'm', startedAt: 5 } as never,
    });
    expect(status.line).not.toBe('Answering in another window');
  });

  it('stops reading as running here the moment this browser’s own turn ends', () => {
    const id = seedConversation();
    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ turn_running: true })]))!);
    useKnownJobs.getState().endTurn(SID);
    const status = conversationStatus(
      useChatStore.getState().conversations[id]!,
      statusContext(useChatStore.getState(), id, false),
    );
    expect(status.state).toBe('idle');
    // A waiting question in the same conversation is not forgotten with it.
    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ turn_running: true, awaiting: 1 })]))!);
    useKnownJobs.getState().endTurn(SID);
    expect(remoteStateOf(useKnownJobs.getState(), SID)).toEqual({
      turnRunning: false,
      awaiting: 1,
    });
  });

  it('is not brought back by a snapshot whose read began before the turn ended here', () => {
    seedConversation();
    const readAt = Date.now() - 50;
    useKnownJobs.getState().endTurn(SID);
    useKnownJobs
      .getState()
      .ingestActivity(
        readActivity(snapshot([session({ turn_running: true })]))!,
        Date.now(),
        readAt,
      );
    expect(remoteStateOf(useKnownJobs.getState(), SID).turnRunning).toBe(false);

    // A read that began after it is believed.
    useKnownJobs
      .getState()
      .ingestActivity(
        readActivity(snapshot([session({ turn_running: true })]))!,
        Date.now() + 10,
        Date.now() + 10,
      );
    expect(remoteStateOf(useKnownJobs.getState(), SID).turnRunning).toBe(true);
  });

  it('is seeded from a session listing only until a snapshot has been read', () => {
    useKnownJobs.getState().seedFromListing([{ session_id: SID, turn_running: true }]);
    expect(remoteStateOf(useKnownJobs.getState(), SID).turnRunning).toBe(true);
    useKnownJobs.getState().clear();
    useActivitySnapshot.setState({ result: { state: 'absent' }, at: 1 });
    useKnownJobs.getState().seedFromListing([{ session_id: SID, turn_running: true }]);
    expect(remoteStateOf(useKnownJobs.getState(), SID).turnRunning).toBe(false);
  });
});

describe('a question waiting in a conversation', () => {
  it('needs the person there, from the snapshot or from the frame that named the conversation', () => {
    const id = seedConversation();
    const status = () =>
      conversationStatus(
        useChatStore.getState().conversations[id]!,
        statusContext(useChatStore.getState(), id, false),
      ).state;

    useKnownJobs.getState().noteAwaitingRequest('await-1', SID, true);
    expect(status()).toBe('needs_you');
    useKnownJobs.getState().noteAwaitingRequest('await-1', SID, false);
    expect(status()).toBe('idle');

    useKnownJobs.getState().ingestActivity(readActivity(snapshot([session({ awaiting: 2 })]))!);
    expect(status()).toBe('needs_you');
  });

  it('counts one question once when the snapshot and a frame both name it', () => {
    useKnownJobs.getState().noteAwaitingRequest('await-1', SID, true);
    useKnownJobs.getState().ingestActivity(readActivity(snapshot([session({ awaiting: 1 })]))!);
    expect(remoteStateOf(useKnownJobs.getState(), SID).awaiting).toBe(1);
  });

  it('takes the review queue’s list as the authority over what frames said', () => {
    useKnownJobs.getState().noteAwaitingRequest('await-gone', SID, true);
    useKnownJobs.getState().setAwaitingRequests([{ request_id: 'await-2', session_id: SID }]);
    expect(useKnownJobs.getState().awaitingRequests).toEqual({
      'await-2': { sessionId: SID, at: expect.any(Number) },
    });
  });

  it('ignores a frame that names no conversation', () => {
    useKnownJobs.getState().noteAwaitingRequest('await-1', null, true);
    expect(useKnownJobs.getState().awaitingRequests).toEqual({});
  });
});

describe('reading the snapshot', () => {
  it('asks since the service’s clock the second time, and shares a read already in flight', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        calls.push(url);
        return Promise.resolve(new Response(JSON.stringify(snapshot()), { status: 200 }));
      }),
    );
    await Promise.all([refreshActivity(auth), refreshActivity(auth)]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain('since=');
    await refreshActivity(auth, { force: true });
    expect(calls[1]).toContain(`since=${encodeURIComponent('2026-11-05T11:00:00Z')}`);
  });

  it('answers an unforced read from the last one inside the minimum gap, and a forced read never', async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        calls.push(url);
        return Promise.resolve(new Response(JSON.stringify(snapshot()), { status: 200 }));
      }),
    );
    await refreshActivity(auth);
    await refreshActivity(auth);
    await refreshActivity(auth);
    expect(calls).toHaveLength(1);
    await refreshActivity(auth, { force: true });
    expect(calls).toHaveLength(2);
  });

  it('stretches the gap while reads keep failing, and returns to it after one succeeds', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          fail
            ? new Response('{}', { status: 429 })
            : new Response(JSON.stringify(snapshot()), { status: 200 }),
        ),
      ),
    );
    expect(activityGap(1_000)).toBe(ACTIVITY_POLL_MS);
    await refreshActivity(auth, { force: true });
    await refreshActivity(auth, { force: true });
    expect(activityGap(1_000)).toBe(ACTIVITY_POLL_MS * 4);
    fail = false;
    await refreshActivity(auth, { force: true });
    expect(activityGap(1_000)).toBe(ACTIVITY_POLL_MS);
  });

  it('reads sooner for a while after something was sent', () => {
    expect(activityGap(1_000)).toBe(ACTIVITY_POLL_MS);
    nudgeActivity(1_000);
    expect(activityGap(2_000)).toBe(ACTIVITY_POLL_FAST_MS);
    expect(activityGap(1_000 + 10 * 60_000)).toBe(ACTIVITY_POLL_MS);
  });
});

describe('whose budget is spent', () => {
  it.each([
    ['session', 'session'],
    ['ACCOUNT', 'account'],
    ['nonsense', undefined],
    [null, undefined],
  ])('reads X-Budget-Scope %s on the 429 without a Retry-After', (header, scope) => {
    const error = errorFromStatus(429, 'budget spent', null, '', undefined, header);
    expect(error).toMatchObject({ kind: 'budget_exhausted' });
    expect(error.budgetScope).toBe(scope);
  });

  it('does not read it on a rate limit, which is not a budget', () => {
    expect(errorFromStatus(429, 'slow down', '3', '', undefined, 'account').kind).toBe(
      'rate_limited',
    );
  });

  it('reads the scope of an error frame, and nothing for a null one', () => {
    const frame = { message: 'm', code: 'budget_exhausted', retryable: false, correlation_id: 'c' };
    expect(errorFromEvent({ ...frame, scope: 'account' }).budgetScope).toBe('account');
    expect(errorFromEvent({ ...frame, scope: null }).budgetScope).toBeUndefined();
  });

  it('locks the conversation for a session budget and the account for the account’s', () => {
    useChatStore.setState({ budgetLocked: {}, accountLock: false });
    useChatStore.getState().lockBudget('c1', 'session');
    useChatStore.getState().lockBudget('c2', 'session');
    expect(useChatStore.getState().accountLock).toBe(false);
    useChatStore.getState().lockBudget('c3', 'account');
    expect(useChatStore.getState().accountLock).toBe('budget_exhausted');
  });
});

describe('the event mirror', () => {
  it('carries the conversation on job, question and artefact frames, and the scope on an error', () => {
    expect(normalizeEvent({ type: 'job_started', job_id: 'j', session_id: SID })).toMatchObject({
      session_id: SID,
    });
    expect(
      normalizeEvent({ type: 'job_failed', job_id: 'j', reason: 'r', session_id: SID }),
    ).toMatchObject({ session_id: SID });
    expect(
      normalizeEvent({ type: 'awaiting_answer', request_id: 'r', session_id: SID }),
    ).toMatchObject({ session_id: SID });
    expect(
      normalizeEvent({ type: 'exhibit', exhibit_id: 'xb-0123456789abcdef', session_id: SID }),
    ).toMatchObject({ session_id: SID });
    expect(
      normalizeEvent({ type: 'error', message: 'm', code: 'budget_exhausted', scope: 'account' }),
    ).toMatchObject({ scope: 'account' });
    expect(normalizeEvent({ type: 'error', message: 'm', code: 'internal' })).toMatchObject({
      scope: null,
    });
  });

  it('reads the user stream’s opening frame, and an older service’s frames without a session', () => {
    expect(normalizeEvent({ type: 'stream_ready', cursor: '12-3' })).toEqual({
      type: 'stream_ready',
      cursor: '12-3',
    });
    expect(normalizeEvent({ type: 'job_completed', job_id: 'j', summary: {} })).toMatchObject({
      session_id: '',
    });
  });
});

describe('a question another device answered', () => {
  const ask = (requestId: string, at?: number) =>
    useKnownJobs.getState().noteAwaitingRequest(requestId, SID, true, at);
  const awaiting = () => remoteStateOf(useKnownJobs.getState(), SID).awaiting;

  it('stops reading as waiting once a snapshot that began after the frame does not count it', () => {
    ask('await-1', 1_000);
    expect(awaiting()).toBe(1);
    // The snapshot is the authority: it began after the frame and counts nothing waiting.
    useKnownJobs.getState().ingestActivity(readActivity(snapshot([session({})]))!, 5_000, 4_000);
    expect(awaiting()).toBe(0);
  });

  it('keeps a frame that arrived after the snapshot read began, until the next one', () => {
    ask('await-1', 4_500);
    useKnownJobs.getState().ingestActivity(readActivity(snapshot([session({})]))!, 5_000, 4_000);
    expect(awaiting()).toBe(1);
    useKnownJobs.getState().ingestActivity(readActivity(snapshot([session({})]))!, 9_000, 8_000);
    expect(awaiting()).toBe(0);
  });

  it('counts what the snapshot says, however many frames named', () => {
    ask('await-1', 1_000);
    ask('await-2', 1_000);
    useKnownJobs
      .getState()
      .ingestActivity(readActivity(snapshot([session({ awaiting: 1 })]))!, 5_000, 4_000);
    expect(awaiting()).toBe(1);
  });
});
