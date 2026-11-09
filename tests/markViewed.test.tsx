import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useChatStore } from '../src/state/chatStore.ts';
import { VIEW_DWELL_MS, useMarkViewed } from '../src/hooks/useConversationStatus.ts';

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

let id: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date('2026-11-05T10:00:00Z'));
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    screenId: null,
    jobFeed: [],
  });
  id = useChatStore.getState().createConversation();
  useChatStore.getState().setScreen(id);
  useChatStore.setState((s) => ({
    conversations: {
      ...s.conversations,
      [id]: { ...s.conversations[id]!, lastViewedAt: 1, sessionId: 's'.repeat(32) },
    },
  }));
});

afterEach(() => {
  cleanup();
  setHidden(false);
  vi.useRealTimers();
});

const viewed = (): number => useChatStore.getState().conversations[id]?.lastViewedAt ?? 0;

describe('marking a conversation as seen', () => {
  it('waits for the dwell, so passing through marks nothing', () => {
    const { unmount } = renderHook(() => useMarkViewed(id));
    act(() => {
      vi.advanceTimersByTime(VIEW_DWELL_MS - 100);
    });
    expect(viewed()).toBe(1);
    unmount();
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(viewed()).toBe(1);
  });

  it('marks it after the dwell, without touching the content clock', () => {
    const updatedAt = useChatStore.getState().conversations[id]?.updatedAt;
    renderHook(() => useMarkViewed(id));
    act(() => {
      vi.advanceTimersByTime(VIEW_DWELL_MS + 10);
    });
    expect(viewed()).toBeGreaterThanOrEqual(Date.now() - 10);
    expect(viewed()).toBeGreaterThan(1);
    expect(useChatStore.getState().conversations[id]?.updatedAt).toBe(updatedAt);
  });

  it('marks nothing while the tab is hidden, and starts counting when it returns', () => {
    setHidden(true);
    renderHook(() => useMarkViewed(id));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(viewed()).toBe(1);

    act(() => setHidden(false));
    act(() => {
      vi.advanceTimersByTime(VIEW_DWELL_MS + 10);
    });
    expect(viewed()).toBeGreaterThan(1);
  });

  it('marks again when something new lands while it stays in front of the person', () => {
    renderHook(() => useMarkViewed(id));
    act(() => {
      vi.advanceTimersByTime(VIEW_DWELL_MS + 10);
    });
    const first = viewed();

    act(() => {
      vi.advanceTimersByTime(30_000);
      useChatStore
        .getState()
        .pushJobFinished({ type: 'job_completed', job_id: 'j1', summary: {} }, 's'.repeat(32));
    });
    // Read at once, with no dwell: it was on screen when it ended, so leaving within the dwell
    // does not turn it into news.
    expect(viewed()).toBeGreaterThan(first);
    // And the completion that belongs to it is read with it.
    expect(useChatStore.getState().jobFeed[0]?.seen).toBe(true);
  });

  it('marks nothing on a panel route, where the last conversation opened is not in front', () => {
    useChatStore.getState().setScreen(null);
    renderHook(() => useMarkViewed(id));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(viewed()).toBe(1);
  });

  it('reads only its own conversation’s completions', () => {
    const other = useChatStore.getState().createConversation();
    useChatStore.getState().setSessionId(other, 'o'.repeat(32));
    useChatStore
      .getState()
      .pushJobFinished({ type: 'job_completed', job_id: 'theirs', summary: {} }, 'o'.repeat(32));

    useChatStore.getState().markViewed(id, Date.now() + 10);

    expect(useChatStore.getState().jobFeed.find((j) => j.event.job_id === 'theirs')?.seen).toBe(
      false,
    );
  });

  it('never moves backwards', () => {
    useChatStore.getState().markViewed(id, 5_000);
    useChatStore.getState().markViewed(id, 3_000);
    expect(viewed()).toBe(5_000);
  });
});
