/**
 * A backlog is not news.
 *
 * `jobFeed` is persisted and kept for seven days; `markDetachedJobsSeen` runs from the
 * `visibilitychange` effect and deliberately early-returns while `document.hidden`, so "unseen" accumulates exactly
 * as designed; and `announced` is a fresh `Set` on every mount. Each of those three is right on
 * its own, and together they made a tab restored **in the background** announce its whole history
 * at once.
 *
 * Measured before the fix: 12 persisted-unseen items aged six days constructed **12** OS
 * notifications on mount — stacked rather than collapsed, because the `tag` is per `job_id`, so
 * the reader gets twelve separate claims that something just finished. Afterwards: **0**, with
 * `document.title` still reading `(12 new) Chemclaw`, which is the channel that can honestly say
 * "there are things here" without dating any of them.
 *
 * The rule is a watermark on `receivedAt` — when THIS client took delivery — rather than an age
 * cutoff, because the question is not how old the job is but whether the page was there when it
 * landed. Both are measured here: the six-day backlog is silent, and a completion arriving after
 * the mount still rings.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { useJobNotifications } from '../src/hooks/useJobNotifications.ts';
import type { JobFeedItem } from '../src/state/chatStore.ts';

const SID = 'a'.repeat(32);
const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1_000;

/** Every notification the hook constructed, in order. */
let constructed: { body: string; tag: string }[] = [];

/** happy-dom has no Notification, which is also how iOS Safari looks — so it is installed here
 *  rather than patched, and the permission is `granted` because a denied one tests nothing. */
class FakeNotification {
  static permission: NotificationPermission = 'granted';
  onclick: (() => void) | null = null;
  constructor(_title: string, options: { body: string; tag: string }) {
    constructed.push(options);
  }
  close(): void {}
}

const backlog = (count: number, age: number): JobFeedItem[] =>
  Array.from({ length: count }, (_, i) => ({
    event: { type: 'job_completed', job_id: `job-${i}`, summary: { converged: true } },
    sessionId: SID,
    conversationId: null,
    receivedAt: Date.now() - age,
    seen: false,
    dismissed: false,
  }));

/** The tab is in the background, which is the only state that notifies at all — and the state in
 *  which `markDetachedJobsSeen` will not clear the backlog. */
const hide = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
};

beforeEach(() => {
  constructed = [];
  (globalThis as Record<string, unknown>).Notification = FakeNotification;
  hide(true);
  useChatStore.setState({ jobFeed: [], notifyOnJobComplete: true });
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).Notification;
  hide(false);
});

describe('a tab restored in the background', () => {
  it('does not announce a week of persisted completions on mount', () => {
    useChatStore.setState({ jobFeed: backlog(12, SIX_DAYS_MS) });

    const { unmount } = renderHook(() => useJobNotifications());

    expect(constructed).toHaveLength(0);
    // The count is not lost — it is carried by the channel that never claims novelty.
    expect(document.title).toBe('(12 new) Chemclaw');
    unmount();
  });

  it('still rings for a job that finishes while it is open', () => {
    useChatStore.setState({ jobFeed: backlog(3, SIX_DAYS_MS) });

    const { unmount } = renderHook(() => useJobNotifications());
    expect(constructed).toHaveLength(0);

    act(() => {
      useChatStore
        .getState()
        .pushJobFinished(
          { type: 'job_completed', job_id: 'fresh', summary: { converged: true } },
          SID,
        );
    });

    expect(constructed).toHaveLength(1);
    expect(constructed[0]?.tag.startsWith(`fresh:${SID}:`)).toBe(true);
    unmount();
  });
});

describe('a turn that ends while the person is elsewhere', () => {
  it('rings from the tab that ran it, whether or not that tab leads', () => {
    hide(true);
    const c = {
      ...newConversation(),
      id: 'c9',
      title: 'Ligand screen',
      messages: [
        { id: 'u', role: 'user' as const, text: 'q', at: 0 },
        {
          id: 'a9',
          role: 'assistant' as const,
          at: 1,
          status: 'done' as const,
          streamedText: '',
          finalText: 'The yield is 82 %.',
          confidence: null,
          unsupportedClaims: [],
          reviewRequired: false,
          verifiedBy: null,
          degradedConnectors: [],
          partialReason: null,
          queued: false,
          trace: [],
          latestPlan: null,
          latestPlanHash: null,
          latestPlanScope: null,
          endedAt: 2,
          error: null,
        },
      ],
    };
    const abort = new AbortController();
    useChatStore.setState({
      conversations: { c9: c },
      order: ['c9'],
      activeId: 'c9',
      turns: {
        c9: {
          conversationId: 'c9',
          messageId: 'a9',
          abort,
          stop: () => undefined,
          abandon: () => undefined,
          startedAt: 0,
        },
      },
    });
    const { unmount } = renderHook(() => useJobNotifications());
    act(() => useChatStore.getState().setTurn('c9', null));
    expect(constructed.map((n) => n.tag)).toEqual(['answer:a9']);
    // Generic: the answer's words stay out of a notification unless details were opted in.
    expect(constructed[0]?.body).toBe('Answer ready');
    unmount();
  });
});

describe('the tab title', () => {
  it('says how many need the person and how many are new, with real numbers', async () => {
    const { tabTitle } = await import('../src/hooks/useJobNotifications.ts');
    expect(tabTitle(0, 0)).toMatch(/^Chemclaw/);
    expect(tabTitle(2, 0)).toBe('(2 need you) Chemclaw');
    expect(tabTitle(0, 14)).toBe('(14 new) Chemclaw');
    expect(tabTitle(3, 11)).toBe('(3 need you · 11 new) Chemclaw');
  });
});
