/**
 * What this tab does when another tab of the same browser writes storage: forget the history when
 * that tab did, take a newer read mark for a conversation, and know the disk changed so the next
 * write merges against it. Loaded after the store, off the first load.
 */

import type { StorageValue } from 'zustand/middleware';
import {
  CHAT_STORAGE_BASE,
  FORGOTTEN_KEY,
  forgetLocalHistory,
  markDiskChanged,
  useChatStore,
} from './chatStore.ts';
import type { Conversation } from './types.ts';

interface Stored {
  conversations?: Record<string, Conversation>;
}

/**
 * Take a newer `lastViewedAt` from what another tab wrote, so reading a conversation in one tab
 * clears its "new" mark in the others without a reload. Nothing else is taken from it.
 */
function adoptViewedFrom(raw: string): void {
  try {
    const stored = (JSON.parse(raw) as StorageValue<Stored>).state;
    if (!stored?.conversations) return;
    const now = Date.now();
    useChatStore.setState((s) => {
      let conversations: Record<string, Conversation> | null = null;
      for (const [id, theirs] of Object.entries(stored.conversations ?? {})) {
        const ours = Object.hasOwn(s.conversations, id) ? s.conversations[id] : undefined;
        const at =
          typeof theirs?.lastViewedAt === 'number' ? Math.min(theirs.lastViewedAt, now) : 0;
        if (ours && at > (ours.lastViewedAt ?? 0)) {
          conversations ??= { ...s.conversations };
          conversations[id] = { ...ours, lastViewedAt: at };
        }
      }
      return conversations ? { conversations } : {};
    });
  } catch {
    // Not ours to parse: nothing to adopt.
  }
}

window.addEventListener('storage', (event) => {
  if (event.key === FORGOTTEN_KEY) {
    if (event.newValue) forgetLocalHistory({ remote: true });
    return;
  }
  if (event.key !== null && !event.key.startsWith(`${CHAT_STORAGE_BASE}.`)) return;
  markDiskChanged();
  const raw = event.newValue;
  if (raw && event.key === useChatStore.persist.getOptions().name) {
    setTimeout(() => adoptViewedFrom(raw), 0);
  }
});
