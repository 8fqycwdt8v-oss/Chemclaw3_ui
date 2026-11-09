/**
 * Messages that could not start because the per-user turn cap is reached. A fifth send is held, not
 * refused: it can be cancelled, and goes out by itself when one of this browser's turns ends or, if
 * the cap is held by turns this browser does not know of, after the service's `Retry-After` and a
 * growing backoff. Oldest first, one per free slot. The store keeps what the screen shows; the
 * auth handle and attachments are not serialisable and live here with the timers. A held message
 * is never dropped: whatever stops it from going out returns the words to the box.
 */

import { mergeReturned } from './draftMerge.ts';
import { backoffMs } from '../lib/backoff.ts';
import { useChatStore } from './chatStore.ts';
import { useExhibitPane } from './exhibitPane.ts';
import type { SendOptions } from './sendMessage.ts';
import { MAX_PARALLEL_TURNS, runningTurnCount } from './turns.ts';

type Sender = (opts: SendOptions) => Promise<void>;

let send: Sender | null = null;

/** Set by the orchestrator, which this module cannot import without a cycle. */
export function configureHeldSender(sender: Sender): void {
  send = sender;
}

/**
 * How many times the service may turn a held message away before the words go back to the box:
 * with the backoff capped at 30 s this is a few minutes of trying.
 */
export const MAX_HELD_ATTEMPTS = 8;

const options = new Map<string, SendOptions>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function clearTimer(conversationId: string): void {
  const timer = timers.get(conversationId);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(conversationId);
}

/**
 * Hold `opts` until a slot is free. `retryAfterSeconds` is the service's own wait (absent when this
 * browser counted the cap itself and no request was made).
 */
export function holdSend(opts: SendOptions, retryAfterSeconds?: number): void {
  const { conversationId } = opts;
  const attempts = (opts.heldAttempts ?? 0) + (retryAfterSeconds === undefined ? 0 : 1);
  if (attempts > MAX_HELD_ATTEMPTS) {
    returnUnsent(opts);
    useChatStore.getState().setHeldSend(conversationId, null);
    useChatStore.getState().setBanner(
      {
        kind: 'warn',
        text: 'Still no free slot after several tries. Your question is back in the box; send it again when an answer has finished.',
      },
      conversationId,
    );
    return;
  }
  // The service's wait is a floor; the backoff grows on top of it for a cap that stays full.
  const retryAt =
    retryAfterSeconds === undefined
      ? null
      : Date.now() + Math.max(retryAfterSeconds * 1_000, backoffMs(attempts));
  // Kept across a re-hold, so a message the service turned away again keeps its place in line.
  const since = opts.heldSince ?? Date.now();
  options.set(conversationId, { ...opts, heldAttempts: attempts, heldSince: since });
  useChatStore.getState().setHeldSend(conversationId, {
    text: opts.text,
    since,
    retryAt,
    attempts,
  });
  clearTimer(conversationId);
  if (retryAt !== null) arm(conversationId, retryAt - Date.now());
}

/** Call `release` after `delayMs`; one timer per message. */
function arm(conversationId: string, delayMs: number): void {
  clearTimer(conversationId);
  timers.set(
    conversationId,
    setTimeout(
      () => {
        timers.delete(conversationId);
        release();
      },
      Math.max(0, delayMs),
    ),
  );
}

/**
 * Put a message's words back into the box (above anything typed since) with their
 * attachments. For a message that left the held slot and then could not go.
 */
export function returnUnsent(
  opts: Pick<SendOptions, 'conversationId' | 'text' | 'exhibitRefs'>,
): void {
  const { conversationId } = opts;
  // A conversation that is gone has no box to return to.
  const state = useChatStore.getState();
  if (!Object.hasOwn(state.conversations, conversationId)) return;
  state.setDraft(conversationId, mergeReturned(opts.text, state.drafts[conversationId]));
  if (opts.exhibitRefs?.length) {
    useExhibitPane.getState().restoreRefs(conversationId, opts.exhibitRefs);
  }
}

/** Give up on a held message: the words go back into the box with their attachments. */
export function cancelHeldSend(conversationId: string): void {
  const held = useChatStore.getState().heldSends[conversationId];
  const opts = options.get(conversationId);
  options.delete(conversationId);
  clearTimer(conversationId);
  if (!held) return;
  useChatStore.getState().setHeldSend(conversationId, null);
  returnUnsent({ conversationId, text: held.text, exhibitRefs: opts?.exhibitRefs });
}

/**
 * Send what can go now: oldest first, while this browser has a free slot and the message's own
 * wait is over. Exported for tests; called when a turn ends and when a wait elapses.
 */
export function release(): void {
  if (!send) return;
  const store = useChatStore.getState();
  const waiting = Object.entries(store.heldSends).sort(([, a], [, b]) => a.since - b.since);
  for (const [conversationId, held] of waiting) {
    if (runningTurnCount(useChatStore.getState()) >= MAX_PARALLEL_TURNS) return;
    if (held.retryAt !== null && held.retryAt > Date.now()) {
      // A timer can fire a hair early; whoever finds the wait unfinished makes sure one is set.
      if (!timers.has(conversationId)) arm(conversationId, held.retryAt - Date.now());
      continue;
    }
    const opts = options.get(conversationId);
    if (!opts) {
      // The store holds a message this module has no way to send (state set from outside).
      useChatStore.getState().setHeldSend(conversationId, null);
      continue;
    }
    const now = useChatStore.getState();
    if (now.accountLock || now.budgetLocked[conversationId] || now.turns[conversationId]) {
      // It can never go while this stands, and nothing else would hand the words back.
      cancelHeldSend(conversationId);
      now.setBanner({ kind: 'info', text: 'Your question is back in the box.' }, conversationId);
      continue;
    }
    options.delete(conversationId);
    clearTimer(conversationId);
    useChatStore.getState().setHeldSend(conversationId, null);
    // Starts synchronously up to its first await, so the next iteration sees the slot taken.
    void send(opts);
  }
  // A message whose conversation is gone has nothing left to wait for.
  for (const conversationId of [...options.keys()]) {
    if (!(conversationId in useChatStore.getState().heldSends)) {
      options.delete(conversationId);
      clearTimer(conversationId);
    }
  }
}

/** Forget the options and timer of a message whose conversation was deleted or reset. */
function sweep(heldSends: Record<string, unknown>): void {
  for (const id of [...options.keys(), ...timers.keys()]) {
    if (!(id in heldSends)) {
      options.delete(id);
      clearTimer(id);
    }
  }
}

// A turn ending frees a slot. Compared by count, since `turns` is a new object on every change.
useChatStore.subscribe((state, previous) => {
  if (state.heldSends !== previous.heldSends) sweep(state.heldSends);
  if (Object.keys(state.heldSends).length === 0) return;
  if (runningTurnCount(state) < runningTurnCount(previous)) release();
});
