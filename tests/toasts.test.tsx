/**
 * The in-app notices: three at most, gone by themselves, never while being read or reached.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TOAST_MS, Toasts } from '../src/components/Toasts.tsx';
import { useToasts, type Toast } from '../src/state/toasts.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';

const toast = (id: string, over: Partial<Toast> = {}): Toast => ({
  id,
  tone: 'ok',
  title: `Answer ready ${id}`,
  body: 'Suzuki · Ligand screen: Yield 82 %',
  conversationId: 'c1',
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
  useToasts.setState({ items: [] });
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

  it('shows three at most and opens the conversation from "Open"', () => {
    const navigate = vi.fn();
    setNavigator(navigate);
    render(<Toasts />);
    act(() => {
      for (const id of ['a', 'b', 'c', 'd'])
        useToasts.getState().push(toast(id, { conversationId: id }));
    });
    expect(screen.getAllByRole('button', { name: 'Open' })).toHaveLength(3);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[2] as HTMLElement);
    expect(navigate).toHaveBeenCalledWith('/c/d');
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['b', 'c']);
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
