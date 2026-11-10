/**
 * One shared clock for everything on screen that counts up.
 *
 * A row per running conversation each with its own `setInterval` is N timers waking the page every
 * second for the same number. This is one interval, started by the first subscriber and stopped
 * with the last, that also stops while the tab is hidden (a hidden tab renders nothing, and the
 * browser throttles its timers anyway). On coming back the clock is brought current at once.
 *
 * Read it with `useNow()`; elapsed time is `now - since`, so a paused clock loses nothing.
 */

import { useSyncExternalStore } from 'react';

const TICK_MS = 1_000;

let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

const hidden = (): boolean => typeof document !== 'undefined' && document.hidden;

function tick(): void {
  now = Date.now();
  for (const listener of listeners) listener();
}

function start(): void {
  if (timer !== null || hidden() || listeners.size === 0) return;
  timer = setInterval(tick, TICK_MS);
}

function stop(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
}

function onVisibility(): void {
  if (hidden()) {
    stop();
    return;
  }
  // Bring the clock current before anyone paints: a tab returning after ten minutes must not show
  // the time it was hidden at.
  if (listeners.size > 0) tick();
  start();
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0 && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  listeners.add(listener);
  // The clock may have been idle for any length of time with nobody listening.
  if (listeners.size === 1) now = Date.now();
  start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    }
  };
}

const snapshot = (): number => now;

/** The current time in epoch milliseconds, re-read once a second while the tab is visible. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** How many components are listening. For tests: a leak shows here before it shows as a timer. */
export function tickerListenerCount(): number {
  return listeners.size;
}
