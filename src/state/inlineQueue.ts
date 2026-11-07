/**
 * The undo window for a decision made from a list (an approval, a rejection, an answer). Choosing
 * does not call the service: it queues the action for `UNDO_MS`, and only when that elapses is the
 * request sent. Until then nothing has happened anywhere, so cancelling has no side effect.
 *
 * The queue is module-level, so closing the popover or leaving the screen does not drop or send
 * the action early: it keeps counting down and a tray says so. What does end it without sending:
 * a page hide, a sign-out, and a timer that fires long after its deadline (the page was asleep,
 * and the person's intent is no longer fresh). One action per key; choosing again while one is
 * pending or sending is ignored.
 *
 * Once sent there is no undo. The service stays the authority: a refusal turns the entry into the
 * outcome it names, and nothing is ever re-sent automatically.
 */

import { announceStatus } from './announce.ts';
import { resetWithHistory } from './chatStore.ts';

export const UNDO_MS = 6_000;
/** A timer that fires this long after its deadline did not run on time: the choice is not sent. */
export const LATE_MS = 10_000;

export type Phase = 'pending' | 'sending' | 'sent' | 'failed' | 'decided' | 'forbidden' | 'changed';

/** What a send came to. `changed`: the thing decided on is no longer what was shown. */
export type Outcome =
  | { phase: 'sent' }
  | { phase: 'decided' }
  | { phase: 'forbidden'; message: string }
  | { phase: 'changed'; message: string }
  | { phase: 'failed'; message: string };

export interface QueuedAction {
  key: string;
  /** What the choice was, in the person's words: "Approved", "Declined", "Answered". */
  chose: string;
  /** Present participle for the tray: "Approving plan". */
  doing: string;
  /** The conversation it concerns, for the tray's line and link. */
  conversationId: string;
  title: string;
  phase: Phase;
  /** When the undo window closes (epoch ms). */
  deadline: number;
  message: string | null;
}

export interface ActionSpec {
  key: string;
  chose: string;
  doing: string;
  conversationId: string;
  title: string;
  /** The request. Not called before the window ends, and never twice for one scheduling. */
  run: () => Promise<Outcome>;
  /** After the send settled, whatever the outcome (refresh the lanes). */
  settled?: (outcome: Outcome) => void;
  /** Said politely when the send succeeded: "Plan approved in X". */
  done: string;
}

interface Slot {
  action: QueuedAction;
  spec: ActionSpec;
  timer: ReturnType<typeof setTimeout> | null;
}

/** How many mounted cards show each key; the tray speaks for an action only when none does. */
const viewerCounts = new Map<string, number>();

const slots = new Map<string, Slot>();
const listeners = new Set<() => void>();
/** The snapshot `useSyncExternalStore` reads: replaced on every change, stable between. */
let snapshot: readonly QueuedAction[] = [];
let viewerSnapshot: ReadonlyMap<string, number> = new Map();
const MAX_SLOTS = 50;

function publish(): void {
  snapshot = [...slots.values()].map((s) => s.action);
  viewerSnapshot = new Map(viewerCounts);
  listeners.forEach((l) => l());
}

export function subscribeActions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const actionsSnapshot = (): readonly QueuedAction[] => snapshot;
export const viewersSnapshot = (): ReadonlyMap<string, number> => viewerSnapshot;
export const actionOf = (key: string): QueuedAction | undefined => slots.get(key)?.action;

function patch(slot: Slot, change: Partial<QueuedAction>): void {
  slot.action = { ...slot.action, ...change };
  publish();
}

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

async function fire(slot: Slot): Promise<void> {
  slot.timer = null;
  if (slot.action.phase !== 'pending') return;
  if (Date.now() - slot.action.deadline > LATE_MS) {
    patch(slot, {
      phase: 'failed',
      message: 'This page was asleep, so nothing was sent. Choose again if you still want to.',
    });
    announceStatus('Nothing was sent. Choose again if you still want to.');
    return;
  }
  if (isOffline()) {
    patch(slot, { phase: 'failed', message: 'You are offline, so nothing was sent.' });
    announceStatus('You are offline, so nothing was sent.');
    return;
  }
  patch(slot, { phase: 'sending' });
  let outcome: Outcome;
  try {
    outcome = await slot.spec.run();
  } catch (err) {
    outcome = {
      phase: 'failed',
      message: err instanceof Error ? err.message : 'The service could not be reached.',
    };
  }
  // Discarded meanwhile (a sign-out): the account that chose is not the one looking.
  if (slots.get(slot.action.key) !== slot) return;
  patch(slot, { phase: outcome.phase, message: 'message' in outcome ? outcome.message : null });
  if (outcome.phase === 'sent') announceStatus(slot.spec.done);
  else if (outcome.phase === 'decided') announceStatus('Already decided elsewhere.');
  slot.spec.settled?.(outcome);
}

/**
 * Queue `spec`. False (and nothing changes) when this key already has an action pending or being
 * sent, or has been sent: a double click, or a second surface showing the same card.
 */
export function scheduleAction(spec: ActionSpec, now = Date.now()): boolean {
  const held = slots.get(spec.key);
  if (held && ['pending', 'sending', 'sent'].includes(held.action.phase)) return false;
  if (slots.size >= MAX_SLOTS) {
    for (const [key, s] of slots) {
      if (!['pending', 'sending'].includes(s.action.phase) && !viewerCounts.get(key)) {
        slots.delete(key);
      }
    }
  }
  const slot: Slot = {
    action: {
      key: spec.key,
      chose: spec.chose,
      doing: spec.doing,
      conversationId: spec.conversationId,
      title: spec.title,
      phase: 'pending',
      deadline: now + UNDO_MS,
      message: null,
    },
    spec,
    timer: null,
  };
  slot.timer = setTimeout(() => void fire(slot), UNDO_MS);
  slots.set(spec.key, slot);
  watchPage();
  publish();
  announceStatus(
    `${spec.chose} in ${spec.title}. Sending in ${UNDO_MS / 1000} seconds. Undo is available.`,
  );
  return true;
}

/** Undo: only an action still in its window can be taken back. */
export function cancelAction(key: string): boolean {
  const slot = slots.get(key);
  if (!slot || slot.action.phase !== 'pending') return false;
  if (slot.timer) clearTimeout(slot.timer);
  slot.timer = null;
  slots.delete(key);
  publish();
  announceStatus(`Undone. Nothing was sent for ${slot.spec.title}.`);
  return true;
}

/** Forget a finished entry (the card went back to asking, or a tray notice was closed). */
export function clearAction(key: string): void {
  const slot = slots.get(key);
  if (!slot || slot.action.phase === 'pending' || slot.action.phase === 'sending') return;
  slots.delete(key);
  publish();
}

/** Drop everything pending without sending: a page hide, a sign-out. */
export function discardActions(): void {
  for (const slot of slots.values()) if (slot.timer) clearTimeout(slot.timer);
  if (slots.size === 0) return;
  slots.clear();
  publish();
}

/** A card mounted showing `key`; returns the disposer. Works before the action exists. */
export function viewAction(key: string): () => void {
  viewerCounts.set(key, (viewerCounts.get(key) ?? 0) + 1);
  publish();
  return () => {
    const n = (viewerCounts.get(key) ?? 1) - 1;
    if (n <= 0) viewerCounts.delete(key);
    else viewerCounts.set(key, n);
    publish();
  };
}

let watching = false;
function watchPage(): void {
  if (watching || typeof window === 'undefined') return;
  watching = true;
  // Unsent means undone: a page that is going away sends nothing on the person's behalf.
  window.addEventListener('pagehide', discardActions);
}

resetWithHistory(discardActions);

/** Test seam. */
export function resetActions(): void {
  discardActions();
  if (typeof window !== 'undefined') window.removeEventListener('pagehide', discardActions);
  watching = false;
}
