/**
 * Reads of the per-conversation turn, banner and lock state for tests that drive one conversation.
 * "The" turn is the only one running; a test with two uses `useChatStore.getState().turns[id]`.
 */

import { useChatStore } from '../src/state/chatStore.ts';
import type { Banner, ComposerLock, LiveTurn } from '../src/state/types.ts';

/** The one running turn, or `null`. */
export const anyTurn = (): LiveTurn | null =>
  Object.values(useChatStore.getState().turns)[0] ?? null;

/** The one conversation banner, else the account's, or `null`. */
export const anyBanner = (): Banner | null => {
  const s = useChatStore.getState();
  return Object.values(s.banners)[0] ?? s.accountBanner;
};

/** The composer lock of a single-conversation test: a spent budget, else a running turn. */
export const anyLock = (): ComposerLock => {
  const s = useChatStore.getState();
  if (s.accountLock || Object.keys(s.budgetLocked).length > 0) return 'budget_exhausted';
  return Object.keys(s.turns).length > 0 ? 'turn_in_flight' : false;
};
