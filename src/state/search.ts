/**
 * Searching conversations by what was said in them: one lowercased text per conversation, shared
 * by the sidebar's search box and the quick switcher.
 */

import type { ChatState } from './chatStore.ts';
import { activityAt } from './turns.ts';
import type { Conversation } from './types.ts';

/**
 * Each conversation's searchable text, lowercased, cached per conversation object (replaced only
 * when it changes), so a streaming turn rebuilds one entry per frame. A `WeakMap` evicts exactly
 * when the conversation is gone.
 */
const haystacks = new WeakMap<Conversation, string>();

export function haystack(c: Conversation): string {
  const cached = haystacks.get(c);
  if (cached !== undefined) return cached;
  // Titles are derived from the first message, so searching them alone would miss anything said
  // later — which is most of what a chemist wants to find again (a batch number, a ligand).
  const built = [
    c.title,
    ...c.messages.map((m) => (m.role === 'user' ? m.text : m.finalText || m.streamedText)),
  ]
    .join('\n')
    .toLowerCase();
  haystacks.set(c, built);
  return built;
}

/**
 * The conversation ids this panel lists, newest first, filtered by search. Pure, so the
 * subscription can be a shallow-compared array.
 */
export function visibleConversationIds(state: ChatState, needle: string): string[] {
  // The store prepends on create but server-merged stubs were appended, so a conversation used
  // ten minutes ago could sit below one from last month. By the last time the person sent, not
  // `updatedAt`, which moves on every token and would swap two streaming rows 60 times a second.
  const at = (id: string): number => {
    const c = state.conversations[id];
    return c ? activityAt(c) : 0;
  };
  const sorted = [...state.order].sort((a, b) => at(b) - at(a));
  if (!needle) return sorted;
  return sorted.filter((id) => {
    const c = state.conversations[id];
    return c ? haystack(c).includes(needle) : false;
  });
}
