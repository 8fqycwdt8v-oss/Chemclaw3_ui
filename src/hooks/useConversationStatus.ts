/**
 * Hooks over the status model: one conversation's status for a row, and the dwell timer that
 * marks the conversation on screen as read.
 */

import { useEffect, useMemo } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { useKnownJobs } from '../state/knownJobs.ts';
import {
  newestEventAt,
  parseStatusKey,
  statusKey,
  type ConversationStatus,
} from '../state/conversationStatus.ts';
import { useDocumentVisible } from '../lib/visibility.ts';

/**
 * How long a conversation must be in front of the person, tab visible, before it counts as seen: a
 * click-through on the way to another conversation marks nothing.
 */
export const VIEW_DWELL_MS = 1_500;

/**
 * A conversation's status. Subscribes to a string that does not change per token, so a list of
 * these rows does not re-render while an answer streams.
 */
export function useConversationStatus(conversationId: string): ConversationStatus {
  const visible = useDocumentVisible();
  // Runs the activity snapshot reports are counted too; subscribing makes the row re-evaluate when
  // that set changes, and `statusKey` reads the same set.
  useKnownJobs((s) => s.jobs);
  const key = useChatStore((s) => statusKey(s, conversationId, visible));
  return useMemo(() => parseStatusKey(key), [key]);
}

/**
 * Mark the conversation on screen as viewed after `VIEW_DWELL_MS`, and again whenever something
 * new lands in it while it stays in front of the person. A hidden tab marks nothing.
 */
export function useMarkViewed(conversationId: string | undefined): void {
  const visible = useDocumentVisible();
  // What counts as news here, as a number that moves only when an answer ends or a run reports.
  const newest = useChatStore((s) => {
    const conv = conversationId ? s.conversations[conversationId] : undefined;
    return conv ? newestEventAt(conv, s.jobFeed) : 0;
  });

  useEffect(() => {
    if (!conversationId || !visible) return;
    const timer = setTimeout(
      () => useChatStore.getState().markViewed(conversationId),
      VIEW_DWELL_MS,
    );
    return () => clearTimeout(timer);
  }, [conversationId, visible, newest]);
}
