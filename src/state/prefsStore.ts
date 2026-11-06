/**
 * Reading preferences that belong to the chemist, not a conversation; currently whether answer
 * structures are drawn automatically.
 *
 * Global, not per conversation: a chemist's preference does not change between threads. RDKit still
 * gates every drawing. Kept out of `chatStore` (versioned, migrated); a bare key written like
 * `themeStore`'s falls back to the default when missing or unreadable.
 */

import { create } from 'zustand';

const STORAGE_KEY = 'chemclaw3.draw-structures';
/** The opt-in to notification details, stored per account (`<base>.<oid>`, `anon` before sign-in). */
export const DETAILS_KEY = 'chemclaw3.notify-details';

let detailsAccount = 'anon';
const detailsKey = (): string => `${DETAILS_KEY}.${detailsAccount}`;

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
  /** Read the signed-in account's own choice; another account's never carries over. */
  loadNotifyDetails: (account: string | null | undefined) => void;
}

export const usePrefsStore = create<PrefsState>()((set) => ({
  drawStructures: read(),
  notifyDetails: read(detailsKey()),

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
  try {
    for (const key of Object.keys(localStorage)) {
      if (key === DETAILS_KEY || key.startsWith(`${DETAILS_KEY}.`)) localStorage.removeItem(key);
    }
  } catch {
    // Blocked storage holds nothing to forget.
  }
  usePrefsStore.setState({ notifyDetails: false });
}
