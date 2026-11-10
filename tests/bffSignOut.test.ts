/**
 * Signing out leaves nothing of the account in this browser: the conversations, and the notices the
 * bell and its list keep for the account.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBffAuth } from '../src/auth/bffAuth.ts';
import { useChatStore, stopAllTurns } from '../src/state/chatStore.ts';
import { useToasts } from '../src/state/toasts.ts';
import { stubFetch } from './helpers.ts';

let restore: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
});
afterEach(() => {
  restore?.();
  restore = null;
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('signing out of a signed-in session', () => {
  it('forgets the account’s kept notices, in every slot, and not only on Reset', async () => {
    restore = stubFetch((url) =>
      url.endsWith('/auth/logout')
        ? new Response(JSON.stringify({ endSessionUrl: null }), {
            headers: { 'content-type': 'application/json' },
          })
        : new Response(
            JSON.stringify({
              authenticated: true,
              account: { id: 'oid-9', username: 'a@b.c', name: 'A', roles: [] },
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
    ).restore;
    const auth = await createBffAuth();
    useToasts.getState().hydrate('oid-9');
    useToasts.getState().push({
      id: 'n1',
      tone: 'ok',
      kind: 'answer',
      title: 'Answer ready',
      body: 'x',
      conversationId: 'c1',
    });
    expect(localStorage.getItem('chemclaw3.notices.v1.oid-9')).not.toBeNull();

    await auth.logout();

    expect(localStorage.getItem('chemclaw3.notices.v1.oid-9')).toBeNull();
    expect(useToasts.getState().history).toEqual([]);
  });

  it('stops every running turn, and waits for the answer, before the session ends', async () => {
    const order: string[] = [];
    restore = stubFetch((url) => {
      if (url.endsWith('/auth/logout')) {
        order.push('logout');
        return new Response(JSON.stringify({ endSessionUrl: null }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          authenticated: true,
          account: { id: 'oid-9', username: 'a@b.c', name: 'A', roles: [] },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }).restore;
    const auth = await createBffAuth();
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setTurn(id, {
      conversationId: id,
      messageId: 'm',
      abort: new AbortController(),
      stop: () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            order.push('stopped');
            resolve();
          }, 20),
        ),
      abandon: () => undefined,
      startedAt: 0,
    });

    await auth.logout();

    expect(order).toEqual(['stopped', 'logout']);
  });

  it('does not wait longer than the cap for a stop the service never answers', async () => {
    vi.useFakeTimers();
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setTurn(id, {
      conversationId: id,
      messageId: 'm',
      abort: new AbortController(),
      stop: () => new Promise<void>(() => undefined),
      abandon: () => undefined,
      startedAt: 0,
    });
    let done = false;
    void stopAllTurns(2_000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toBe(true);
    vi.useRealTimers();
  });
});
