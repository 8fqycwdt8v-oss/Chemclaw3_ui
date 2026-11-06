/**
 * The welcome tour in a new conversation: shown once, stepped through, folded away when finished,
 * and reopened on request; and the board's greeting.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { STARTERS, TOUR_STEPS, WelcomeTour } from '../src/components/WelcomeTour.tsx';
import { greeting } from '../src/components/ActivityBoard.tsx';
import { PREFILL_EVENT } from '../src/state/composerEvents.ts';
import { usePrefsStore } from '../src/state/prefsStore.ts';

const tourText = (): string =>
  screen.getByRole('region', { name: 'Welcome tour' }).textContent ?? '';

const show = (): void => {
  render(
    <MemoryRouter>
      <WelcomeTour />
    </MemoryRouter>,
  );
};

beforeEach(() => {
  localStorage.clear();
  usePrefsStore.setState({ welcomeSeen: false });
});
afterEach(cleanup);

describe('WelcomeTour', () => {
  it('opens on the first step for a browser that has not seen it', () => {
    show();
    expect(tourText()).toContain(`1 of ${TOUR_STEPS.length}`);
    expect(tourText()).toContain(TOUR_STEPS[0]!.title);
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  });

  it('steps forward and back, and ends on a button that says so', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(tourText()).toContain(TOUR_STEPS[1]!.title);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(tourText()).toContain(TOUR_STEPS[0]!.title);
    for (let i = 0; i < TOUR_STEPS.length - 1; i++) {
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('region', { name: 'Welcome tour' })).toBeNull();
    expect(usePrefsStore.getState().welcomeSeen).toBe(true);
    expect(localStorage.getItem('chemclaw3.welcome-seen')).toBe('on');
  });

  it('is closed by its close button, stays closed for a returning browser, and can be reopened', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Close the welcome tour' }));
    expect(screen.queryByRole('region', { name: 'Welcome tour' })).toBeNull();
    cleanup();

    show();
    expect(screen.queryByRole('region', { name: 'Welcome tour' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Take the quick tour' }));
    expect(tourText()).toContain('1 of');
  });

  it('fills the composer with an example question and sends nothing', () => {
    const seen = vi.fn();
    window.addEventListener(PREFILL_EVENT, seen);
    show();
    fireEvent.click(screen.getByRole('button', { name: STARTERS[0]! }));
    window.removeEventListener(PREFILL_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect((seen.mock.calls[0]![0] as CustomEvent).detail).toBe(STARTERS[0]);
  });

  it('says "artefact", never the code names, and names nothing from elsewhere', () => {
    const words = [...TOUR_STEPS.flatMap((s) => [s.title, s.body]), ...STARTERS].join(' ');
    expect(words).not.toMatch(/exhibit|artifact/i);
  });
});

describe('greeting', () => {
  const at = (h: number): Date => new Date(2026, 10, 6, h, 0);
  it('follows the clock and uses the first name only', () => {
    expect(greeting(at(8), 'Mara Klein')).toBe('Good morning, Mara.');
    expect(greeting(at(13), 'Mara')).toBe('Good afternoon, Mara.');
    expect(greeting(at(20), '  Mara Klein ')).toBe('Good evening, Mara.');
  });
  it('drops the comma when there is no name', () => {
    expect(greeting(at(8))).toBe('Good morning.');
    expect(greeting(at(8), '   ')).toBe('Good morning.');
  });
});
