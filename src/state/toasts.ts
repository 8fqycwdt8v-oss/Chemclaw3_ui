/**
 * In-app notices for work that finished in a conversation the person is not looking at. A store of
 * its own, outside the chat store: they are never persisted and never belong to a conversation's
 * record. At most `MAX_TOASTS` show; a new one for the same event replaces its old self. Every
 * notice is also kept in `history` (the last `MAX_HISTORY` of this session), so one that timed out
 * or was dismissed can still be found.
 */

import { create } from 'zustand';

export type ToastTone = 'ok' | 'warn' | 'danger';

/** What happened, for the icon: tone alone would say only good, careful or bad. */
export type ToastKind =
  'answer' | 'needs_you' | 'answer_failed' | 'job_completed' | 'job_failed' | 'job_ended';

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

export const MAX_TOASTS = 3;
export const MAX_HISTORY = 20;

interface ToastState {
  items: Toast[];
  history: Toast[];
  /** `quiet`: another surface already shows it, so it is kept in the history and not stacked. */
  push: (toast: Omit<Toast, 'at'> & { at?: number }, options?: { quiet?: boolean }) => void;
  dismiss: (id: string) => void;
  /** Drop what is showing and what was kept (a sign-out). */
  clear: () => void;
}

export const useToasts = create<ToastState>()((set) => ({
  items: [],
  history: [],
  push(input, options) {
    const toast: Toast = { ...input, at: input.at ?? Date.now() };
    set((s) => ({
      items: options?.quiet
        ? s.items
        : [...s.items.filter((t) => t.id !== toast.id), toast].slice(-MAX_TOASTS),
      history: [toast, ...s.history.filter((t) => t.id !== toast.id)].slice(0, MAX_HISTORY),
    }));
  },
  dismiss(id) {
    set((s) => ({ items: s.items.filter((t) => t.id !== id) }));
  },
  clear() {
    set({ items: [], history: [] });
  },
}));
