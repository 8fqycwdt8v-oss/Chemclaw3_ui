/**
 * In-app notices for work that finished in a conversation the person is not looking at. A store of
 * its own, outside the chat store: they are never persisted and never belong to a conversation's
 * record. At most `MAX_TOASTS` show; a new one for the same event replaces its old self. Every
 * notice is also kept in `history` (the last `MAX_HISTORY`), so one that timed out or was dismissed
 * can still be found. The history is kept in this browser for the account (a reload keeps it) and
 * is forgotten with the rest of the account's local history on sign-out or Reset. `seenAt` is when
 * the list was last opened; what came after it is the bell's unread count.
 */

import { create } from 'zustand';

export const TOAST_TONES = ['ok', 'warn', 'danger'] as const;
export type ToastTone = (typeof TOAST_TONES)[number];

/** What happened, for the icon: tone alone would say only good, careful or bad. */
export const TOAST_KINDS = [
  'answer',
  'needs_you',
  'answer_failed',
  'job_completed',
  'job_failed',
  'job_ended',
] as const;
export type ToastKind = (typeof TOAST_KINDS)[number];

export interface Toast {
  /** The event it announces, so a repeat replaces rather than stacks. */
  id: string;
  tone: ToastTone;
  kind: ToastKind;
  title: string;
  body: string;
  /** Where "Open" goes. */
  conversationId: string;
  /** When it was raised (epoch ms). */
  at: number;
}

/** From this many at once the stack is one card instead of cards. */
export const MAX_TOASTS = 3;
/** How many are kept to be counted in that one card. */
export const MAX_BURST = 50;
export const MAX_HISTORY = 20;

/** Per account (`<base>.<oid>`, `anon` before sign-in), like the history it sits beside. */
const NOTICES_KEY = 'chemclaw3.notices.v1';

const noticesKey = (account: string | null | undefined): string =>
  `${NOTICES_KEY}.${account || 'anon'}`;

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether a stored value is a notice this build could have written. */
export function isToast(value: unknown): value is Toast {
  const t = value as Partial<Record<keyof Toast, unknown>> | null;
  return (
    typeof t === 'object' &&
    t !== null &&
    typeof t.id === 'string' &&
    typeof t.title === 'string' &&
    typeof t.body === 'string' &&
    typeof t.at === 'number' &&
    Number.isFinite(t.at) &&
    typeof t.kind === 'string' &&
    (TOAST_KINDS as readonly string[]).includes(t.kind) &&
    typeof t.tone === 'string' &&
    (TOAST_TONES as readonly string[]).includes(t.tone) &&
    typeof t.conversationId === 'string' &&
    CONVERSATION_ID.test(t.conversationId)
  );
}

/** What this account's last session left, bounded and checked: storage is not trusted. */
function readKept(account: string | null | undefined): { history: Toast[]; seenAt: number } {
  try {
    const raw = JSON.parse(localStorage.getItem(noticesKey(account)) ?? 'null') as {
      history?: unknown;
      seenAt?: unknown;
    } | null;
    const history = Array.isArray(raw?.history)
      ? (raw.history as unknown[]).filter(isToast).slice(0, MAX_HISTORY)
      : [];
    return { history, seenAt: typeof raw?.seenAt === 'number' ? raw.seenAt : 0 };
  } catch {
    return { history: [], seenAt: 0 };
  }
}

interface ToastState {
  items: Toast[];
  history: Toast[];
  /** When the list was last opened (epoch ms). */
  seenAt: number;
  /** The account whose history this is. */
  account: string | null;
  /** `quiet`: another surface already shows it, so it is kept in the history and not stacked. */
  push: (toast: Omit<Toast, 'at'> & { at?: number }, options?: { quiet?: boolean }) => void;
  dismiss: (id: string) => void;
  /** The list was opened: everything so far counts as seen. */
  markSeen: () => void;
  /** Load the account's kept history (the app knows who is signed in). */
  hydrate: (account: string | null | undefined) => void;
  /** Drop what is showing and what was kept, in every account's slot (a sign-out). */
  clear: () => void;
}

/** How many notices came after the list was last opened. */
export const unreadCount = (s: Pick<ToastState, 'history' | 'seenAt'>): number =>
  s.history.filter((t) => t.at > s.seenAt).length;

export const useToasts = create<ToastState>()((set) => ({
  items: [],
  history: [],
  seenAt: 0,
  account: null,
  push(input, options) {
    const toast: Toast = { ...input, at: input.at ?? Date.now() };
    set((s) => ({
      items: options?.quiet
        ? s.items
        : [...s.items.filter((t) => t.id !== toast.id), toast].slice(-MAX_BURST),
      history: [toast, ...s.history.filter((t) => t.id !== toast.id)].slice(0, MAX_HISTORY),
    }));
  },
  dismiss(id) {
    set((s) => ({ items: s.items.filter((t) => t.id !== id) }));
  },
  markSeen() {
    set({ seenAt: Date.now() });
  },
  hydrate(account) {
    set({ ...readKept(account), items: [], account: account ?? null });
  },
  clear() {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(`${NOTICES_KEY}.`)) localStorage.removeItem(key);
      }
    } catch {
      // Blocked storage holds nothing to forget.
    }
    set({ items: [], history: [], seenAt: 0 });
  },
}));

// Kept as it changes, so a reload finds the list (and what was unread) as it was. Not written for a
// change that only moves what is showing, and not after a clear, which leaves nothing behind.
useToasts.subscribe((state, previous) => {
  if (state.history === previous.history && state.seenAt === previous.seenAt) return;
  if (state.history.length === 0 && state.seenAt === 0) return;
  try {
    localStorage.setItem(
      noticesKey(state.account),
      JSON.stringify({ history: state.history, seenAt: state.seenAt }),
    );
  } catch {
    // A full or blocked store only costs the reload's copy.
  }
});
