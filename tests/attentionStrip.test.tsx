/**
 * The top bar's attention strip, and the one taxonomy it shares with every other surface that
 * sorts conversations by what they ask of the person.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AttentionStrip } from '../src/components/AttentionStrip.tsx';
import { STRIP_HINT_MS, stripHintKey } from '../src/components/StripHint.tsx';
import { forgetLocalHistory, newConversation, useChatStore } from '../src/state/chatStore.ts';
import {
  attentionKey,
  conversationStatus,
  idsInLane,
  laneCountsKey,
  laneOf,
  needsAttention,
  statusContext,
  type ConversationState,
} from '../src/state/conversationStatus.ts';
import { sidebarLayout } from '../src/state/sidebarLayout.ts';
import { rankConversations, parseQuery } from '../src/state/switcher.ts';
import { boardModel } from '../src/state/activityBoard.ts';
import { liveSuffix, OVERRUN_ANSWER_MS } from '../src/components/LiveLine.tsx';
import type { AssistantMessage, Conversation, LiveTurn } from '../src/state/types.ts';

const now = Date.now();

const assistant = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: now - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'Done.',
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
  endedAt: now - 5_000,
  error: null,
  ...over,
});

const conv = (title: string, over: Partial<Conversation> = {}): Conversation => ({
  ...newConversation(),
  title,
  sessionId: title.toLowerCase().replaceAll(' ', '').padEnd(32, '0'),
  lastViewedAt: now,
  messages: [{ id: 'u', role: 'user', text: 'q', at: now - 9_000 }, assistant()],
  ...over,
});

const live = (id: string, startedAt = now - 3_000): LiveTurn => ({
  conversationId: id,
  messageId: 'a1',
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt,
});

const ask = (): Conversation['messages'] => [
  { id: 'u', role: 'user', text: 'q', at: now - 9_000 },
  assistant({
    trace: [
      { id: 'q', at: now - 6_000, kind: 'question', question: { question: '?', options: [] } },
    ],
  }),
];

/** One conversation in each state the taxonomy names. */
function seed(): Record<string, string> {
  const list = {
    question: conv('Question', { messages: ask() }),
    failed: conv('Failed', {
      lastViewedAt: now - 60_000,
      messages: [
        { id: 'u', role: 'user', text: 'q', at: now - 9_000 },
        assistant({ status: 'error', error: { kind: 'capacity', message: 'Shed.' } }),
      ],
    }),
    cut: conv('Cut off', {
      lastViewedAt: now - 60_000,
      messages: [
        { id: 'u', role: 'user', text: 'q', at: now - 9_000 },
        assistant({ status: 'aborted', interruptedByReload: true }),
      ],
    }),
    running: conv('Running'),
    fresh: conv('Fresh', { lastViewedAt: now - 60_000 }),
    idle: conv('Idle'),
  };
  useChatStore.setState({
    conversations: Object.fromEntries(Object.values(list).map((c) => [c.id, c])),
    order: Object.values(list).map((c) => c.id),
    activeId: null,
    screenId: null,
    turns: { [list.running.id]: live(list.running.id) },
    heldSends: {},
    jobFeed: [],
  });
  return Object.fromEntries(Object.entries(list).map(([k, c]) => [k, c.id]));
}

beforeEach(() => {
  cleanup();
});
afterEach(cleanup);

describe('one taxonomy', () => {
  it('sorts the states into needs, running and new, and nothing else', () => {
    const lanes: Record<ConversationState, string | null> = {
      needs_you: 'needs',
      failed: 'needs',
      interrupted: 'needs',
      answering: 'running',
      in_line: 'running',
      calculating: 'running',
      unread: 'new',
      stopped: null,
      idle: null,
    };
    for (const [state, lane] of Object.entries(lanes)) {
      expect(laneOf(state as ConversationState)).toBe(lane);
    }
    expect(needsAttention('interrupted')).toBe(true);
    expect(needsAttention('answering')).toBe(false);
  });

  it('is what the strip, the sidebar, the board, the switcher and the tab count all say', () => {
    const ids = seed();
    const s = useChatStore.getState();
    const needs = [ids.question, ids.failed, ids.cut] as string[];

    expect(idsInLane(s, 'needs', false).sort()).toEqual([...needs].sort());
    expect(laneCountsKey(s, false)).toBe('3.1.1');
    // The sidebar lifts exactly those into its strip.
    expect(sidebarLayout(s, '', false, null).strip.sort()).toEqual([...needs].sort());
    // The board lists exactly those as needing the person.
    expect(
      boardModel(s, null, null, now)
        .needs.map((i) => i.id)
        .sort(),
    ).toEqual([...needs].sort());
    // The switcher's filter finds exactly those.
    expect(
      rankConversations(s, parseQuery('is:needs'), null, false)
        .map((h) => h.id)
        .sort(),
    ).toEqual([...needs].sort());
    // The tab title counts those and the new result; the icon says which kind.
    expect(attentionKey(s, false)).toBe('3.1.failed');
    // And each conversation's own state is in the lane the others used.
    for (const id of needs) {
      const c = s.conversations[id] as Conversation;
      expect(laneOf(conversationStatus(c, statusContext(s, id, false)).state)).toBe('needs');
    }
  });

  it('lets no conversation count in two lanes', () => {
    seed();
    const s = useChatStore.getState();
    const all = (['needs', 'running', 'new'] as const).flatMap((lane) => idsInLane(s, lane, false));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('the strip', () => {
  it('shows a count per lane, opens a lane’s conversations, and says nothing is there otherwise', async () => {
    const ids = seed();
    render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    const group = screen.getByRole('group', { name: 'What needs attention' });
    expect(within(group).getByRole('button', { name: '3 need you' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: '1 running' })).toBeTruthy();
    expect(within(group).getByRole('button', { name: '1 new result' })).toBeTruthy();

    fireEvent.keyDown(within(group).getByRole('button', { name: '3 need you' }), {
      key: 'Enter',
    });
    expect(await screen.findByRole('menuitem', { name: /^Question/ })).toBeTruthy();
    // "Go to next", then the three conversations.
    expect(screen.getAllByRole('menuitem')).toHaveLength(4);
    fireEvent.keyDown(document.activeElement ?? group, { key: 'Escape' });

    // A lane with nothing in it is stated, not offered.
    act(() => {
      useChatStore.setState((st) => ({ turns: {}, conversations: st.conversations }));
    });
    expect(within(group).queryByRole('button', { name: /running/ })).toBeNull();
    expect(within(group).getByText('0 running')).toBeTruthy();
    void ids;
  });

  it('says its words beside each count, and a lane’s title and its longest wait when opened', async () => {
    const ids = seed();
    render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    const group = screen.getByRole('group', { name: 'What needs attention' });
    // The words are drawn from `sm` up; the accessible name stays the full sentence.
    expect(within(group).getByRole('button', { name: '3 need you' }).textContent).toBe(
      '3 need you',
    );
    expect(within(group).getByRole('button', { name: '1 new result' }).textContent).toBe('1 new');

    fireEvent.keyDown(within(group).getByRole('button', { name: '3 need you' }), {
      key: 'Enter',
    });
    const menu = await screen.findByRole('menu');
    // The list is a lazy chunk: the first menu opened in a run shows "Reading…" first.
    expect(await within(menu).findByText('Needs you')).toBeTruthy();
    const next = within(menu).getByRole('menuitem', { name: /^Go to next/ });
    expect(next.textContent).toMatch(/oldest · /);
    void ids;
  });

  it('puts focus in the composer, not back on the menu button, after an item opens a conversation', async () => {
    seed();
    render(
      <MemoryRouter>
        <AttentionStrip />
        <textarea id="composer-input" aria-label="composer" />
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: '3 need you' }), { key: 'Enter' });
    const menu = await screen.findByRole('menu');
    fireEvent.keyDown(within(menu).getByRole('menuitem', { name: /^Go to next/ }), {
      key: 'Enter',
    });
    await waitFor(() => expect(document.activeElement?.id).toBe('composer-input'));
  });

  it('shows the result’s headline under a new result, as plain text', async () => {
    seed();
    const fresh = Object.values(useChatStore.getState().conversations).find(
      (c) => c.title === 'Fresh',
    ) as Conversation;
    const answer = fresh.messages[1] as AssistantMessage;
    answer.finalText = '**Yield** is <b>82 %</b> with Pd/SPhos.\n\nMore detail.';
    render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: '1 new result' }), { key: 'Enter' });
    const item = await screen.findByRole('menuitem', { name: /^Fresh/ });
    // Markdown marks are stripped, and markup is shown as the text it is, never parsed.
    expect(item.textContent).toContain('Yield is');
    expect(item.textContent).toContain('82 %');
    expect(item.textContent).not.toContain('**');
    expect(item.querySelector('b')).toBeNull();
  });

  it('does not assert a zero while the service is unreachable', () => {
    seed();
    render(
      <MemoryRouter>
        <AttentionStrip stale />
      </MemoryRouter>,
    );
    const group = screen.getByRole('group', { name: 'What needs attention' });
    expect(
      within(group).getByText(/Can’t reach the service — counts may be out of date/),
    ).toBeTruthy();
    act(() => {
      useChatStore.setState((st) => ({ turns: {}, conversations: st.conversations }));
    });
    // The empty lane reads as unknown, not as a checked zero.
    expect(within(group).getByText('–')).toBeTruthy();
    expect(within(group).getByText('running: not known')).toBeTruthy();
    expect(within(group).queryByText('0 running')).toBeNull();
  });

  it('follows the store: a lane empties when its conversation is read', () => {
    const ids = seed();
    render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: '1 new result' })).toBeTruthy();
    act(() => useChatStore.getState().markViewed(ids.fresh as string, Date.now() + 1));
    expect(screen.queryByRole('button', { name: /new result/ })).toBeNull();
  });
});

describe('an answer that has overrun', () => {
  it('says it is still running, in minutes, once it passes the service’s wall clock', () => {
    const status = { state: 'answering', runningJobs: 0, line: 'Writing', since: 0 } as const;
    expect(liveSuffix(status, 3 * 60_000)).toBe('3:00');
    expect(liveSuffix(status, OVERRUN_ANSWER_MS + 32 * 60_000)).toBe('still running 42 min');
  });

  it('holds a calculation to the same threshold, and counts it up until then', () => {
    const status = {
      state: 'calculating',
      runningJobs: 1,
      line: '1 calculation',
      since: 0,
    } as const;
    expect(liveSuffix(status, 3 * 60_000)).toBe('longest 3:00');
    expect(liveSuffix(status, 25 * 60_000)).toBe('still running 25 min');
  });
});

describe('the touch hint', () => {
  const HINT = 'Tap a count to see what needs you';
  const pointer = (coarse: boolean): void => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  };
  const strip = async () => {
    const rendered = render(
      <MemoryRouter>
        <AttentionStrip />
      </MemoryRouter>,
    );
    // The hint's own chunk resolves, and it decides on the next tick.
    for (let tick = 0; tick < 3; tick += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    return rendered;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('is said once on a touch screen when there is a count to tap, then not again', async () => {
    seed();
    pointer(true);
    const first = await strip();
    expect(screen.getByText(HINT)).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(STRIP_HINT_MS + 100);
    });
    expect(screen.queryByText(HINT)).toBeNull();

    first.unmount();
    await strip();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('is not said with a mouse, or with nothing to tap', async () => {
    seed();
    pointer(false);
    await strip();
    expect(screen.queryByText(HINT)).toBeNull();
    cleanup();

    pointer(true);
    useChatStore.setState({ conversations: {}, order: [], turns: {} });
    await strip();
    expect(screen.queryByText(HINT)).toBeNull();
    // Nothing was said, so nothing is used up.
    expect(localStorage.getItem(stripHintKey(null))).toBeNull();
  });

  it('is said again to the next person once sign-out has cleared the flag', async () => {
    seed();
    pointer(true);
    const first = await strip();
    expect(localStorage.getItem(stripHintKey(null))).not.toBeNull();
    first.unmount();

    forgetLocalHistory();
    expect(localStorage.getItem(stripHintKey(null))).toBeNull();
    seed();
    await strip();
    expect(screen.getByText(HINT)).toBeTruthy();
  });
});
