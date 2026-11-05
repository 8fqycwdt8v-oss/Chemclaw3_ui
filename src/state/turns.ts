/**
 * What the rest of the app asks about running turns. Selectors return primitives, so a token flush
 * (which replaces `conversations` ~60 times a second) never re-renders a subscriber of these.
 */

import type { ChatState } from './chatStore.ts';
import type { Conversation, ComposerLock } from './types.ts';

/**
 * The service's per-user cap on concurrent turns (`values.yaml`), which counts queued messages and
 * detached turns too. This browser's own count can only under-state it, so a send past this is
 * held without asking and one under it may still be answered 429.
 */
export const MAX_PARALLEL_TURNS = 4;

type TurnsSlice = Pick<ChatState, 'turns'>;

/** How many turns this browser has running or being followed. */
export const runningTurnCount = (s: TurnsSlice): number => Object.keys(s.turns).length;

/** Whether `conversationId` has a turn of its own running here. */
export const hasTurn = (s: TurnsSlice, conversationId: string): boolean =>
  s.turns[conversationId] !== undefined;

/** The conversation's lock, in the order a reader should be told: its own turn, then budgets. */
export function composerLockFor(
  s: Pick<ChatState, 'turns' | 'budgetLocked' | 'accountLock'>,
  conversationId: string,
): ComposerLock {
  if (s.accountLock || s.budgetLocked[conversationId]) return 'budget_exhausted';
  return s.turns[conversationId] ? 'turn_in_flight' : false;
}

/**
 * When the conversation's work last changed what the person sorts by: sending, creating. Falls
 * back to `updatedAt` for conversations stored before the field existed.
 */
export const activityAt = (c: Pick<Conversation, 'lastActivityAt' | 'updatedAt'>): number =>
  c.lastActivityAt ?? c.updatedAt;

/** When the person last had the conversation open and visible; absent reads as "up to date". */
export const viewedAt = (c: Pick<Conversation, 'lastViewedAt' | 'updatedAt'>): number =>
  c.lastViewedAt ?? c.updatedAt;

/**
 * The conversations whose newest answer a reload cut off, as one comma-joined string (a primitive
 * a selector can compare), the one named by `firstId` leading and the rest most recent first. Only
 * the newest assistant message is read, so the scan costs the same however long a transcript is.
 */
export function interruptedKey(s: Pick<ChatState, 'conversations'>, firstId?: string): string {
  const found: Conversation[] = [];
  for (const c of Object.values(s.conversations)) {
    for (let i = c.messages.length - 1; i >= 0; i -= 1) {
      const m = c.messages[i];
      if (m?.role !== 'assistant') continue;
      if (m.interruptedByReload) found.push(c);
      break;
    }
  }
  return found
    .sort((a, b) => (a.id === firstId ? -1 : b.id === firstId ? 1 : activityAt(b) - activityAt(a)))
    .map((c) => c.id)
    .join(',');
}
