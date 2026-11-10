/**
 * Conversations kept open as tabs along the top: opened by visiting one, closed by the person, in
 * the order they were opened. The list is a convenience, not state anybody depends on: it is kept
 * per account in this browser, silently drops a conversation that no longer exists, and is empty
 * when storage is blocked.
 */

import { create } from 'zustand';
import { resetWithHistory } from './chatStore.ts';
import { openTabsKey } from './storageKeys.ts';

/** More than this and the strip stops being a way to switch; the oldest unselected goes first. */
export const MAX_TABS = 8;

/** `ids` with `id` appended if absent; over the limit, the oldest tab other than `id` is dropped. */
export function withTab(ids: readonly string[], id: string, max = MAX_TABS): string[] {
  if (ids.includes(id)) return [...ids];
  const next = [...ids, id];
  while (next.length > max) {
    const drop = next.findIndex((x) => x !== id);
    next.splice(drop, 1);
  }
  return next;
}

/** `ids` without `id`. */
export const withoutTab = (ids: readonly string[], id: string): string[] =>
  ids.filter((x) => x !== id);

/** Where to go when `id` is closed: the tab before it, else the one after, else nowhere. */
export function afterClosing(ids: readonly string[], id: string): string | null {
  const at = ids.indexOf(id);
  if (at < 0) return null;
  return ids[at - 1] ?? ids[at + 1] ?? null;
}

const read = (account: string | null): string[] => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(openTabsKey(account)) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const write = (account: string | null, ids: readonly string[]): void => {
  try {
    localStorage.setItem(openTabsKey(account), JSON.stringify(ids));
  } catch {
    // The tabs then last for this page only.
  }
};

interface TabsState {
  /** Whose list `ids` is; a change of account loads that account's own. */
  account: string | null;
  ids: readonly string[];
  /** Switch to an account's list (the first load, a sign-in). */
  load: (account: string | null) => void;
  open: (id: string) => void;
  close: (id: string) => void;
  /** Keep only conversations that still exist. */
  prune: (exists: (id: string) => boolean) => void;
  reset: () => void;
}

export const useTabs = create<TabsState>()((set, get) => ({
  account: null,
  ids: [],
  load(account) {
    set({ account, ids: read(account) });
  },
  open(id) {
    const { ids, account } = get();
    if (ids.includes(id)) return;
    const next = withTab(ids, id);
    write(account, next);
    set({ ids: next });
  },
  close(id) {
    const { ids, account } = get();
    const next = withoutTab(ids, id);
    write(account, next);
    set({ ids: next });
  },
  prune(exists) {
    const { ids, account } = get();
    const next = ids.filter(exists);
    if (next.length === ids.length) return;
    write(account, next);
    set({ ids: next });
  },
  reset: () => set({ account: null, ids: [] }),
}));

resetWithHistory(() => useTabs.getState().reset());
