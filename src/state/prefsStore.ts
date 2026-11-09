/**
 * Reading preferences that belong to the chemist, not a conversation; currently whether answer
 * structures are drawn automatically.
 *
 * Global, not per conversation: a chemist's preference does not change between threads. RDKit still
 * gates every drawing. Kept out of `chatStore` (versioned, migrated); a bare key written like
 * `themeStore`'s falls back to the default when missing or unreadable.
 */

import { create } from 'zustand';
import { forgetKeysUnder } from './storageKeys.ts';

const STORAGE_KEY = 'chemclaw3.draw-structures';
/** The opt-in to notification details, stored per account (`<base>.<oid>`, `anon` before sign-in). */
export const DETAILS_KEY = 'chemclaw3.notify-details';

let detailsAccount = 'anon';
const detailsKey = (): string => `${DETAILS_KEY}.${detailsAccount}`;
const WELCOME_KEY = 'chemclaw3.welcome-seen';

const read = (key = STORAGE_KEY): boolean => {
  try {
    return localStorage.getItem(key) === 'on';
  } catch {
    // Private mode, or storage denied. Non-persistent is still usable for this session.
    return false;
  }
};

interface PrefsState {
  /**
   * Draw every structure an answer names without being asked. Off by default: an unrequested
   * affordance should be a button, not a picture.
   */
  drawStructures: boolean;
  setDrawStructures: (on: boolean) => void;
  /**
   * Put the answer's first line, the project and the run's summary in desktop notifications. Off
   * by default: a notification shows on a locked screen and in screen shares, so what it says is
   * generic unless the person opts in. Separate from the notification opt-in itself, which an
   * earlier choice must not widen.
   */
  notifyDetails: boolean;
  setNotifyDetails: (on: boolean) => void;
  /**
   * The first-run welcome tour has been finished or skipped. Off until then, so a new browser sees
   * the tour once; a person can always reopen it from the empty conversation.
   */
  welcomeSeen: boolean;
  setWelcomeSeen: (seen: boolean) => void;
  /** Read the signed-in account's own choice; another account's never carries over. */
  loadNotifyDetails: (account: string | null | undefined) => void;
}

export const usePrefsStore = create<PrefsState>()((set) => ({
  drawStructures: read(),
  notifyDetails: read(detailsKey()),

  welcomeSeen: read(WELCOME_KEY),

  setWelcomeSeen(seen) {
    try {
      if (seen) localStorage.setItem(WELCOME_KEY, 'on');
      else localStorage.removeItem(WELCOME_KEY);
    } catch {
      // The tour is then offered again next time; nothing is lost.
    }
    set({ welcomeSeen: seen });
  },

  loadNotifyDetails(account) {
    detailsAccount = account || 'anon';
    set({ notifyDetails: read(detailsKey()) });
  },

  setNotifyDetails(on) {
    try {
      if (on) localStorage.setItem(detailsKey(), 'on');
      else localStorage.removeItem(detailsKey());
    } catch {
      // As below: the session still gets the setting.
    }
    set({ notifyDetails: on });
  },

  setDrawStructures(on) {
    try {
      if (on) localStorage.setItem(STORAGE_KEY, 'on');
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // As above: the session still gets the setting, it just does not outlive the tab.
    }
    set({ drawStructures: on });
  },
}));

/** Remove every account's notification-details choice, and the unscoped one an earlier build wrote. */
export function forgetNotifyDetails(): void {
  forgetKeysUnder(DETAILS_KEY);
  usePrefsStore.setState({ notifyDetails: false });
}
