/**
 * Moving through the conversation list by key: to the next or previous row, or to the next that
 * has news for the person. The order is the sidebar's (the strip, then each group), so a key and
 * the eye agree about what "next" is.
 */

import type { Project } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import { conversationStatus, needsAttention, statusContext } from './conversationStatus.ts';
import { sidebarLayout } from './sidebarLayout.ts';

export type Direction = 1 | -1;

/** Conversation ids in the order the sidebar lists them. */
export function listedOrder(
  s: ChatState,
  viewing: boolean,
  projects: readonly Project[] | null,
): string[] {
  const layout = sidebarLayout(s, '', viewing, projects);
  return [...layout.strip, ...layout.groups.flatMap((g) => g.ids)];
}

/** The row after (or before) `from`; the first when there is no current one; not past the ends. */
export function neighbour(
  order: readonly string[],
  from: string | null,
  dir: Direction,
): string | null {
  if (order.length === 0) return null;
  const at = from === null ? -1 : order.indexOf(from);
  if (at < 0) return order[dir === 1 ? 0 : order.length - 1] ?? null;
  return order[at + dir] ?? null;
}

/**
 * The next conversation that needs the person, has failed or holds a new result, going round the
 * list and skipping the one on screen. `null` when nothing is waiting.
 */
export function nextAttention(
  s: ChatState,
  order: readonly string[],
  from: string | null,
  dir: Direction,
): string | null {
  const at = from === null ? -1 : order.indexOf(from);
  for (let step = 1; step <= order.length; step += 1) {
    const index =
      ((((at < 0 ? (dir === 1 ? -1 : 0) : at) + dir * step) % order.length) + order.length) %
      order.length;
    const id = order[index];
    const conv = id ? s.conversations[id] : undefined;
    if (!id || !conv || id === from) continue;
    // Not `viewing`: the tab is in front, but the question is what has not been looked at.
    if (needsAttention(conversationStatus(conv, statusContext(s, id, false)).state)) return id;
  }
  return null;
}
