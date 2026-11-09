/**
 * The undo window: a choice made from a list is sent once its window ends and not before, can be
 * taken back until then, is never sent twice, and is dropped (not sent) when the page goes away.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LATE_MS,
  UNDO_MS,
  actionOf,
  cancelAction,
  discardActions,
  resetActions,
  scheduleAction,
  type ActionSpec,
  type Outcome,
} from '../src/state/inlineQueue.ts';

const spec = (run: () => Promise<Outcome>, over: Partial<ActionSpec> = {}): ActionSpec => ({
  key: 'plan:s:h',
  chose: 'Approved',
  doing: 'Approving plan',
  conversationId: 'c1',
  title: 'Solvent screen',
  done: 'Plan approved in Solvent screen.',
  run,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
  resetActions();
});
afterEach(() => {
  resetActions();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the undo window', () => {
  it('sends after the window and not before', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    expect(scheduleAction(spec(run))).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(run).not.toHaveBeenCalled();
    expect(actionOf('plan:s:h')?.phase).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(actionOf('plan:s:h')?.phase).toBe('sent');
  });

  it('sends nothing when undone', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    scheduleAction(spec(run));
    expect(cancelAction('plan:s:h')).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(run).not.toHaveBeenCalled();
    expect(actionOf('plan:s:h')).toBeUndefined();
  });

  it('ignores a second choice for the same key, pending or sent', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    expect(scheduleAction(spec(run))).toBe(true);
    expect(scheduleAction(spec(run))).toBe(false);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(scheduleAction(spec(run))).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('cannot undo once sending has begun', async () => {
    let release: (o: Outcome) => void = () => undefined;
    scheduleAction(spec(() => new Promise<Outcome>((r) => (release = r))));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(actionOf('plan:s:h')?.phase).toBe('sending');
    expect(cancelAction('plan:s:h')).toBe(false);
    release({ phase: 'sent' });
    await vi.advanceTimersByTimeAsync(0);
    expect(actionOf('plan:s:h')?.phase).toBe('sent');
  });

  it('keeps counting down with no card mounted (the queue is module-level)', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    scheduleAction(spec(run));
    // Nothing subscribes: the popover that queued it is gone.
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('drops pending actions without sending when the page hides or the account changes', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    scheduleAction(spec(run));
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(run).not.toHaveBeenCalled();
    scheduleAction(spec(run, { key: 'k2' }));
    discardActions();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(run).not.toHaveBeenCalled();
  });

  it('rolls back visibly when offline and does not send', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    scheduleAction(spec(run));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(run).not.toHaveBeenCalled();
    expect(actionOf('plan:s:h')?.phase).toBe('failed');
    expect(actionOf('plan:s:h')?.message).toMatch(/offline/i);
  });

  it('does not send a timer that fired long after its deadline', async () => {
    const run = vi.fn(async (): Promise<Outcome> => ({ phase: 'sent' }));
    scheduleAction(spec(run));
    // The page slept: the timer runs on wake, long after the window.
    vi.setSystemTime(Date.now() + UNDO_MS + LATE_MS + 1);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(run).not.toHaveBeenCalled();
    expect(actionOf('plan:s:h')?.phase).toBe('failed');
  });

  it.each<[string, Outcome]>([
    ['already decided elsewhere', { phase: 'decided' }],
    ['refused', { phase: 'forbidden', message: 'no' }],
    ['changed', { phase: 'changed', message: 'moved' }],
  ])('takes the outcome the request came to: %s', async (_name, outcome) => {
    scheduleAction(spec(async () => outcome));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(actionOf('plan:s:h')?.phase).toBe(outcome.phase);
  });

  it('turns a thrown request into a failure that may be chosen again', async () => {
    const run = vi.fn(async (): Promise<Outcome> => {
      throw new Error('network down');
    });
    scheduleAction(spec(run));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(actionOf('plan:s:h')).toMatchObject({ phase: 'failed', message: 'network down' });
    expect(scheduleAction(spec(run))).toBe(true);
  });
});
