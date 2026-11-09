/**
 * Two tabs of one browser on one account: a sign-out in one empties the other, a conversation read
 * in one stops being new in the other, and a flush reads the disk only when another tab may have
 * written it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'chemclaw3.chat.v2.anon';

async function freshStore() {
  vi.resetModules();
  const store = await import('../src/state/chatStore.ts');
  // The listener travels in its own chunk.
  await import('../src/state/crossTab.ts');
  return store;
}

function counted() {
  const store = new Map<string, string>();
  const reads: string[] = [];
  const fake = {
    length: 0,
    key: () => null,
    getItem: (k: string) => {
      reads.push(k);
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  return { fake, store, reads };
}

afterEach(() => vi.unstubAllGlobals());

describe('forgetting the history', () => {
  it('tells the other tabs, which then forget theirs and write nothing back', async () => {
    const { useChatStore, flushChatPersistence, forgetLocalHistory } = await freshStore();
    const { fake, store } = counted();
    vi.stubGlobal('localStorage', fake);
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().appendUserMessage(id, 'a private question');
    flushChatPersistence();
    expect(store.get(KEY)).toContain('a private question');

    // This tab is the one the person did not sign out in: it hears of it through storage.
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'chemclaw3.forgotten', newValue: String(Date.now()) }),
    );
    flushChatPersistence();

    expect(JSON.stringify(useChatStore.getState().conversations)).not.toContain(
      'a private question',
    );
    expect(store.get(KEY) ?? '').not.toContain('a private question');
    expect(forgetLocalHistory).toBeTypeOf('function');
  });

  it('marks the key for the other tabs when this tab is the one that forgets', async () => {
    const { forgetLocalHistory } = await freshStore();
    const { fake, store } = counted();
    vi.stubGlobal('localStorage', fake);
    forgetLocalHistory();
    expect(store.get('chemclaw3.forgotten')).toBeTruthy();
  });

  it('does not write what was waiting to be written after the history is removed', async () => {
    vi.useFakeTimers();
    try {
      const { useChatStore, forgetLocalHistory } = await freshStore();
      const { fake, store } = counted();
      vi.stubGlobal('localStorage', fake);
      const id = useChatStore.getState().createConversation();
      useChatStore.getState().appendUserMessage(id, 'second write, throttled');
      forgetLocalHistory({ remote: true });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.get(KEY) ?? '').not.toContain('second write');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('reading in one tab', () => {
  it('clears the new mark in another tab from the storage event, and never moves it back', async () => {
    const { useChatStore } = await freshStore();
    const { fake } = counted();
    vi.stubGlobal('localStorage', fake);
    const id = useChatStore.getState().createConversation();
    useChatStore.setState((s) => ({
      conversations: { ...s.conversations, [id]: { ...s.conversations[id]!, lastViewedAt: 1 } },
    }));
    const ours = useChatStore.getState().conversations[id];
    const at = Date.now() - 1_000;
    const write = (lastViewedAt: number) =>
      JSON.stringify({
        version: 3,
        state: { conversations: { [id]: { ...ours, lastViewedAt } }, order: [id] },
      });

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: write(at) }));
    await vi.waitFor(() =>
      expect(useChatStore.getState().conversations[id]?.lastViewedAt).toBe(at),
    );

    window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: write(at - 500) }));
    await new Promise((r) => setTimeout(r, 20));
    expect(useChatStore.getState().conversations[id]?.lastViewedAt).toBe(at);
  });
});

describe('a read mark missing on one side', () => {
  const MARK = Date.now() - 2_000;
  const cases: [string, number | undefined, number | undefined, number | undefined][] = [
    // [case, ours, theirs, ours after]
    ['theirs is missing: ours stays', MARK, undefined, MARK],
    ['ours is missing: theirs is taken', undefined, MARK, MARK],
    ['both are missing: nothing is invented', undefined, undefined, undefined],
  ];

  it.each(cases)('from the storage event, %s', async (_name, ours, theirs, after) => {
    const { useChatStore } = await freshStore();
    const { fake } = counted();
    vi.stubGlobal('localStorage', fake);
    const id = useChatStore.getState().createConversation();
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        [id]: { ...s.conversations[id]!, lastViewedAt: ours } as never,
      },
    }));
    const held = useChatStore.getState().conversations[id];
    const written = { ...held, lastViewedAt: theirs };
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY,
        newValue: JSON.stringify({
          version: 3,
          state: { conversations: { [id]: written }, order: [id] },
        }),
      }),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(useChatStore.getState().conversations[id]?.lastViewedAt).toBe(after);
  });
});

describe('the cost of a flush', () => {
  it('reads the disk once, and again only after another tab wrote', async () => {
    const { useChatStore, flushChatPersistence } = await freshStore();
    const { fake, reads } = counted();
    vi.stubGlobal('localStorage', fake);
    const id = useChatStore.getState().createConversation();
    flushChatPersistence();
    const first = reads.length;

    for (let i = 0; i < 3; i += 1) {
      useChatStore.getState().appendUserMessage(id, `q ${i}`);
      flushChatPersistence();
    }
    expect(reads.length).toBe(first);

    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    useChatStore.getState().appendUserMessage(id, 'after the other tab');
    flushChatPersistence();
    expect(reads.length).toBeGreaterThan(first);
  });
});
