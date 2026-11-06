/** Conversations kept open as tabs: the list rules, and the strip that shows them. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { TabStrip } from '../src/components/TabStrip.tsx';
import { useTabSync } from '../src/state/tabSync.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { afterClosing, MAX_TABS, useTabs, withTab, withoutTab } from '../src/state/tabs.ts';
import { openTabsKey } from '../src/state/storageKeys.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import type { Conversation } from '../src/state/types.ts';

vi.mock('../src/auth/AuthContext.tsx', () => ({ useAuth: () => ({ settled: true }) }));

const now = Date.now();
const conv = (id: string): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'server',
  title: `Chat ${id}`,
  createdAt: 0,
  updatedAt: now,
  lastViewedAt: now,
  lastActivityAt: now,
  messages: [],
  contextLost: false,
});

describe('tab list rules', () => {
  it('appends once and drops the oldest other tab past the limit', () => {
    expect(withTab(['a', 'b'], 'b')).toEqual(['a', 'b']);
    const full = Array.from({ length: MAX_TABS }, (_, i) => `t${i}`);
    const next = withTab(full, 'new');
    expect(next).toHaveLength(MAX_TABS);
    expect(next).not.toContain('t0');
    expect(next.at(-1)).toBe('new');
  });

  it('closes by removal and picks the tab before, else after', () => {
    expect(withoutTab(['a', 'b', 'c'], 'b')).toEqual(['a', 'c']);
    expect(afterClosing(['a', 'b', 'c'], 'b')).toBe('a');
    expect(afterClosing(['a', 'b', 'c'], 'a')).toBe('b');
    expect(afterClosing(['a'], 'a')).toBeNull();
    expect(afterClosing(['a'], 'zzz')).toBeNull();
  });
});

const Where = (): React.JSX.Element => <p data-testid="where">{useLocation().pathname}</p>;

/** What the shell does: keep the list in step with the page, draw the strip once there are two. */
const Shell = ({ active }: { active: string }): React.JSX.Element => {
  const count = useTabSync(active);
  return count >= 2 ? <TabStrip activeId={active} /> : <></>;
};

const show = (active: string): void => {
  render(
    <MemoryRouter initialEntries={[`/c/${active}`]}>
      <Shell active={active} />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useTabs.getState().reset();
  useKnownJobs.getState().clear();
  useChatStore.setState({
    conversations: { a: conv('a'), b: conv('b'), c: conv('c') },
    order: ['a', 'b', 'c'],
    activeId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
    viewer: 'me',
  });
});
afterEach(cleanup);

describe('tab strip', () => {
  it('shows nothing for one conversation and a link list from two', () => {
    useTabs.getState().load('me');
    show('a');
    expect(screen.queryByRole('navigation', { name: 'Open conversations' })).toBeNull();
    cleanup();
    useTabs.getState().open('b');
    show('b');
    const nav = screen.getByRole('navigation', { name: 'Open conversations' });
    expect(within(nav).getAllByRole('link')).toHaveLength(2);
    expect(
      within(nav)
        .getByRole('link', { name: /Chat b/ })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it('keeps the list per account in storage', () => {
    useTabs.getState().load('me');
    useTabs.getState().open('a');
    useTabs.getState().open('b');
    expect(JSON.parse(localStorage.getItem(openTabsKey('me')) ?? '[]')).toEqual(['a', 'b']);
    expect(localStorage.getItem(openTabsKey('someone-else'))).toBeNull();
  });

  it('closing the open tab moves to its neighbour; closing another stays put', () => {
    useTabs.getState().load('me');
    useTabs.getState().open('a');
    useTabs.getState().open('b');
    useTabs.getState().open('c');
    show('b');
    fireEvent.click(screen.getByRole('button', { name: 'Close Chat c' }));
    expect(screen.getByTestId('where').textContent).toBe('/c/b');
    fireEvent.click(screen.getByRole('button', { name: 'Close Chat b' }));
    expect(screen.getByTestId('where').textContent).toBe('/c/a');
  });

  it('drops a conversation that no longer exists', () => {
    useTabs.getState().load('me');
    useTabs.getState().open('a');
    useTabs.getState().open('b');
    useTabs.getState().open('c');
    useChatStore.setState({ conversations: { a: conv('a'), b: conv('b') }, order: ['a', 'b'] });
    show('a');
    expect(useTabs.getState().ids).toEqual(['a', 'b']);
  });
});
