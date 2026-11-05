/**
 * A held message is never lost: whatever stops it from going out hands the words back, a refused
 * retry leaves the conversation as it was, and nothing outlives a deleted conversation.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import { sendMessage } from '../src/state/sendMessage.ts';
import { MAX_HELD_ATTEMPTS, holdSend, release } from '../src/state/heldSends.ts';
import type { AuthProvider } from '../src/auth/types.ts';
import { sseFrames, stubFetch } from './helpers.ts';

const auth: AuthProvider = {
  mode: 'dev',
  account: null,
  getAccessToken: async () => null,
  login: async () => undefined,
  logout: async () => undefined,
  handleUnauthorized: async () => false,
};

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

let restore: (() => void) | null = null;
beforeEach(reset);
afterEach(() => {
  restore?.();
  restore = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a message released from the hold', () => {
  it('goes back to the box when the conversation has since hit its budget', () => {
    const id = useChatStore.getState().createConversation();
    holdSend({ conversationId: id, text: 'wait for me', auth });
    useChatStore.getState().lockBudget(id, 'session');

    release();

    expect(useChatStore.getState().heldSends).toEqual({});
    expect(useChatStore.getState().drafts[id]).toBe('wait for me');
  });

  it('goes back to the box when the account budget is spent', () => {
    const id = useChatStore.getState().createConversation();
    holdSend({ conversationId: id, text: 'account words', auth });
    useChatStore.setState({ accountLock: 'budget_exhausted' });

    release();

    expect(useChatStore.getState().drafts[id]).toBe('account words');
  });

  it('is handed back by sendMessage itself when a lock arrives between the release and the send', async () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().lockBudget(id, 'session');

    await sendMessage({ conversationId: id, text: 'raced', auth, heldSince: 1 });

    expect(useChatStore.getState().drafts[id]).toBe('raced');
  });

  it('does not overwrite a newer draft', () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setDraft(id, 'typed since');
    holdSend({ conversationId: id, text: 'older', auth });
    useChatStore.getState().lockBudget(id, 'session');

    release();

    expect(useChatStore.getState().drafts[id]).toBe('typed since');
  });
});

describe('a message the service keeps turning away', () => {
  it('comes back to the box with a message after the allowed tries', () => {
    const id = useChatStore.getState().createConversation();

    holdSend(
      { conversationId: id, text: 'still refused', auth, heldAttempts: MAX_HELD_ATTEMPTS },
      1,
    );

    expect(useChatStore.getState().heldSends).toEqual({});
    expect(useChatStore.getState().drafts[id]).toBe('still refused');
    expect(useChatStore.getState().banners[id]).toMatchObject({ kind: 'warn' });
  });

  it('leaves the order, the edit clock and a chosen name as they were while it retries', async () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        [id]: {
          ...(s.conversations[id] as NonNullable<(typeof s.conversations)[string]>),
          title: 'Suzuki ligands',
          customTitle: true,
          updatedAt: 100,
          lastActivityAt: 100,
        },
      },
    }));
    const stub = stubFetch((url, init) => {
      if (url.endsWith('/sessions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ session_id: '1'.repeat(32) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ detail: 'too many concurrent turns for this user' }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '30' },
      });
    });
    restore = stub.restore;

    await sendMessage({ conversationId: id, text: 'try', auth });

    const conversation = useChatStore.getState().conversations[id];
    expect(conversation?.messages).toHaveLength(0);
    expect(conversation).toMatchObject({
      title: 'Suzuki ligands',
      updatedAt: 100,
      lastActivityAt: 100,
    });
    expect(useChatStore.getState().heldSends[id]).toBeDefined();
  });
});

describe('what a deleted conversation leaves behind', () => {
  it('has no timer or options of a held message', () => {
    vi.useFakeTimers();
    const id = useChatStore.getState().createConversation();
    holdSend({ conversationId: id, text: 'held', auth }, 30);
    expect(vi.getTimerCount()).toBe(1);

    useChatStore.getState().deleteConversation(id);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('takes no banner for a conversation that no longer exists', () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().deleteConversation(id);

    useChatStore.getState().setBanner({ kind: 'error', text: 'late' }, id);

    expect(useChatStore.getState().banners).toEqual({});
  });
});

describe('the budget that is promoted to the account', () => {
  it('needs the other session lock to be less than a day old', () => {
    vi.useFakeTimers();
    const a = useChatStore.getState().createConversation();
    const b = useChatStore.getState().createConversation();
    useChatStore.getState().lockBudget(a);
    vi.advanceTimersByTime(25 * 60 * 60 * 1000);

    useChatStore.getState().lockBudget(b);
    expect(useChatStore.getState().accountLock).toBe(false);

    vi.advanceTimersByTime(60 * 60 * 1000);
    const c = useChatStore.getState().createConversation();
    useChatStore.getState().lockBudget(c);
    expect(useChatStore.getState().accountLock).toBe('budget_exhausted');
  });
});

describe('a reattach after the view fell behind', () => {
  it('is marked as holding a stream slot, which the event-stream budget counts', async () => {
    const stub = stubFetch((url, init) => {
      if (url.endsWith('/sessions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ session_id: '2'.repeat(32) }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/turn/stream')) {
        // Open and silent, like a turn still running.
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              init?.signal?.addEventListener('abort', () =>
                controller.error(new DOMException('aborted', 'AbortError')),
              );
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      }
      return new Response(
        sseFrames([
          {
            type: 'error',
            message: 'behind',
            code: 'stream_lagged',
            retryable: true,
            correlation_id: '',
          },
        ]),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    });
    restore = stub.restore;
    const id = useChatStore.getState().createConversation();

    const sending = sendMessage({ conversationId: id, text: 'long one', auth });
    await vi.waitFor(() => expect(useChatStore.getState().turns[id]?.watching).toBe(true));

    useChatStore.getState().turns[id]?.abort.abort();
    await sending;
  });
});
