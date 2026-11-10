import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { tickerListenerCount, useNow } from '../src/lib/ticker.ts';
import { ElapsedTimer } from '../src/components/chem/ElapsedTimer.tsx';

function Clock(): React.JSX.Element {
  return <span data-testid="now">{useNow()}</span>;
}

const setHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'],
  });
  vi.setSystemTime(new Date('2026-11-05T10:00:00Z'));
});

afterEach(() => {
  cleanup();
  setHidden(false);
  vi.useRealTimers();
});

describe('the shared ticker', () => {
  it('runs one interval however many components listen', () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    render(
      <>
        <Clock />
        <Clock />
        <Clock />
      </>,
    );
    expect(tickerListenerCount()).toBe(3);
    // Our interval is the only one started for the three.
    const ours = spy.mock.calls.filter(([, ms]) => ms === 1_000);
    expect(ours).toHaveLength(1);
    spy.mockRestore();
  });

  it('advances once a second and stops with its last listener', () => {
    const { unmount } = render(<Clock />);
    const read = (): number => Number(screen.getByTestId('now').textContent);
    const first = read();

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(read()).toBe(first + 3_000);

    unmount();
    expect(tickerListenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pauses while the tab is hidden and is current the moment it returns', () => {
    render(<Clock />);
    const read = (): number => Number(screen.getByTestId('now').textContent);
    const before = read();

    act(() => setHidden(true));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    // Nothing woke the page while hidden.
    expect(read()).toBe(before);

    act(() => setHidden(false));
    expect(read()).toBe(before + 60_000);
  });

  it('drives the elapsed timer', () => {
    const since = Date.now();
    render(<ElapsedTimer since={since} />);
    expect(screen.queryByText(/\d:\d\d/)).toBeNull();

    act(() => {
      vi.advanceTimersByTime(65_000);
    });
    expect(screen.getByText('1:05')).toBeTruthy();
  });
});
