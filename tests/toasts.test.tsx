/**
 * The in-app notices: three at most, gone by themselves, never while being read or reached.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TOAST_MS, Toasts } from '../src/components/Toasts.tsx';
import { registerAnnouncer } from '../src/state/announce.ts';
import { useToasts, type Toast } from '../src/state/toasts.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';

const toast = (id: string, over: Partial<Toast> = {}): Omit<Toast, 'at'> => ({
  id,
  tone: 'ok',
  kind: 'answer',
  title: `Answer ready ${id}`,
  body: 'Suzuki · Ligand screen: Yield 82 %',
  conversationId: 'c1',
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
  useToasts.setState({ items: [], history: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setNavigator(null);
});

describe('the toast stack', () => {
  it('is one labelled region, not a live region of its own', () => {
    act(() => useToasts.getState().push(toast('a')));
    render(<Toasts />);
    const region = screen.getByRole('region', { name: 'Notifications' });
    expect(region.getAttribute('aria-live')).toBeNull();
    expect(region.querySelector('[role="status"],[role="alert"],[aria-live]')).toBeNull();
  });

  it('opens the conversation from "Open" on a notice', () => {
    const navigate = vi.fn();
    setNavigator(navigate);
    render(<Toasts />);
    act(() => {
      for (const id of ['a', 'b']) useToasts.getState().push(toast(id, { conversationId: id }));
    });
    expect(screen.getAllByRole('button', { name: 'Open' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1] as HTMLElement);
    expect(navigate).toHaveBeenCalledWith('/c/b');
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['a']);
  });

  it('shows a burst as one card that counts every notice and opens the board', () => {
    const navigate = vi.fn();
    setNavigator(navigate);
    render(<Toasts />);
    act(() => {
      for (const id of ['a', 'b', 'c', 'd'])
        useToasts.getState().push(toast(id, { conversationId: id }));
      useToasts.getState().push(toast('e', { kind: 'needs_you', tone: 'warn' }));
    });
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
    // Mixed kinds are "updates"; three of one kind name the noun (next test). All five are counted.
    expect(screen.getByText('5 updates')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open board' }));
    expect(navigate).toHaveBeenCalledWith('/activity');
    expect(useToasts.getState().items).toEqual([]);
    // Nothing that disappeared is lost: all five are in the history.
    expect(useToasts.getState().history).toHaveLength(5);
  });

  it('names what a burst of one kind is, and says it once with its count', () => {
    const said: string[] = [];
    const stop = registerAnnouncer((message) => said.push(message));
    try {
      render(<Toasts />);
      act(() => {
        for (const id of ['a', 'b', 'c'])
          useToasts.getState().push(toast(id, { conversationId: id }));
      });
      expect(screen.getByText('3 answers ready')).toBeTruthy();
      expect(said).toEqual(['3 answers ready. Open the board to see them.']);
    } finally {
      stop();
    }
  });

  it('does not stack a notice another surface already shows, but keeps it in the history', () => {
    act(() => useToasts.getState().push(toast('q'), { quiet: true }));
    expect(useToasts.getState().items).toEqual([]);
    expect(useToasts.getState().history.map((t) => t.id)).toEqual(['q']);
  });

  it('hides itself after a while', () => {
    render(<Toasts />);
    act(() => useToasts.getState().push(toast('a')));
    act(() => vi.advanceTimersByTime(TOAST_MS - 1));
    expect(useToasts.getState().items).toHaveLength(1);
    act(() => vi.advanceTimersByTime(2));
    expect(useToasts.getState().items).toHaveLength(0);
  });

  it('waits while the pointer is over it, then finishes the time it had left', () => {
    render(<Toasts />);
    act(() => useToasts.getState().push(toast('a')));
    act(() => vi.advanceTimersByTime(TOAST_MS - 1_000));
    const region = screen.getByRole('region', { name: 'Notifications' });
    fireEvent.mouseEnter(region);
    act(() => vi.advanceTimersByTime(60_000));
    expect(useToasts.getState().items).toHaveLength(1);
    fireEvent.mouseLeave(region);
    act(() => vi.advanceTimersByTime(900));
    expect(useToasts.getState().items).toHaveLength(1);
    act(() => vi.advanceTimersByTime(200));
    expect(useToasts.getState().items).toHaveLength(0);
  });

  it('waits while focus is inside it, for a keyboard user', () => {
    render(<Toasts />);
    act(() => useToasts.getState().push(toast('a')));
    fireEvent.focus(screen.getByRole('button', { name: 'Open' }));
    act(() => vi.advanceTimersByTime(60_000));
    expect(useToasts.getState().items).toHaveLength(1);
    fireEvent.blur(screen.getByRole('button', { name: 'Open' }), { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(TOAST_MS + 1));
    expect(useToasts.getState().items).toHaveLength(0);
  });

  it('can be dismissed by name', () => {
    render(<Toasts />);
    act(() => useToasts.getState().push(toast('a')));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss: Answer ready a' }));
    expect(useToasts.getState().items).toHaveLength(0);
  });
});

describe('notices read back from storage', () => {
  const good = { ...toast('g'), at: 5 };

  it('keeps well-formed ones and drops anything this build could not have written', () => {
    localStorage.setItem(
      'chemclaw3.notices.v1.oid-x',
      JSON.stringify({
        history: [
          good,
          { ...good, id: 'k', kind: 'constructor' },
          { ...good, id: 't', tone: 'loud' },
          { ...good, id: 'b', body: 42 },
          { ...good, id: 'c', conversationId: '../x' },
          { ...good, id: 'p', conversationId: '__proto__x/..' },
          'text',
          null,
        ],
        seenAt: 1,
      }),
    );
    useToasts.getState().hydrate('oid-x');
    expect(useToasts.getState().history.map((t) => t.id)).toEqual(['g']);
    localStorage.clear();
  });

  it('shows no icon or words for a kind it does not know', async () => {
    const { iconFor, wordFor } = await import('../src/components/toastIcons.tsx');
    expect(iconFor('constructor')).toBeUndefined();
    expect(wordFor('constructor')).toBe('');
    expect(wordFor('answer')).toBe('Answer ready');
  });

  it('hands focus to the next control when the one that held it is replaced', () => {
    render(<Toasts />);
    act(() => {
      useToasts.getState().push(toast('a', { conversationId: 'a' }));
      useToasts.getState().push(toast('b', { conversationId: 'b' }));
    });
    const open = screen.getAllByRole('button', { name: 'Open' })[0] as HTMLElement;
    open.focus();
    expect(document.activeElement).toBe(open);
    // A third notice folds the two cards into one; the focused button is gone.
    act(() => useToasts.getState().push(toast('c', { conversationId: 'c' })));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open board' }));
  });
});
