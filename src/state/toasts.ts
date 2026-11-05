/**
 * In-app notices for work that finished in a conversation the person is not looking at. A store of
 * its own, outside the chat store: they are never persisted and never belong to a conversation's
 * record. At most `MAX_TOASTS` show; a new one for the same event replaces its old self.
 */

import { create } from 'zustand';

export type ToastTone = 'ok' | 'warn' | 'danger';

export interface Toast {
  /** The event it announces, so a repeat replaces rather than stacks. */
  id: string;
  tone: ToastTone;
  title: string;
  body: string;
  /** Where "Open" goes. */
  conversationId: string;
}

export const MAX_TOASTS = 3;

interface ToastState {
  items: Toast[];
  push: (toast: Toast) => void;
  dismiss: (id: string) => void;
}

export const useToasts = create<ToastState>()((set) => ({
  items: [],
  push(toast) {
    set((s) => ({
      items: [...s.items.filter((t) => t.id !== toast.id), toast].slice(-MAX_TOASTS),
    }));
  },
  dismiss(id) {
    set((s) => ({ items: s.items.filter((t) => t.id !== id) }));
  },
}));
