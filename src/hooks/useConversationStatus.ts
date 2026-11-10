/**
 * Hooks over the status model: one conversation's status for a row, and the dwell timer that
 * marks the conversation on screen as read.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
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
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const key = useChatStore((s) => statusKey(s, conversationId, visible));
  return useMemo(() => parseStatusKey(key), [key]);
}

/**
 * Mark the conversation on screen as viewed after `VIEW_DWELL_MS`, and again whenever something
 * new lands in it while it stays in front of the person. A hidden tab marks nothing.
 */
export function useMarkViewed(conversationId: string | undefined): void {
  const visible = useDocumentVisible();
  // Only the route's own conversation can be looked at: on a panel, `activeId` is stale.
  const onScreen = useChatStore(
    (s) => conversationId !== undefined && s.screenId === conversationId,
  );
  // What counts as news here, as a number that moves only when an answer ends or a run reports.
  const newest = useChatStore((s) => {
    const conv = conversationId ? s.conversations[conversationId] : undefined;
    return conv ? newestEventAt(conv, s.jobFeed) : 0;
  });

  /** The newest event this conversation had when the effect last ran, to tell an arrival from an opening. */
  const previous = useRef<{ id: string | undefined; newest: number }>({ id: undefined, newest: 0 });

  useEffect(() => {
    const before = previous.current;
    previous.current = { id: conversationId, newest };
    if (!conversationId || !visible || !onScreen) return;
    // Something ended while the person was looking: they saw it end, so it is read at once and
    // leaving within the dwell does not turn it into news. (Opening a conversation still waits.)
    if (before.id === conversationId && newest > before.newest) {
      useChatStore.getState().markViewed(conversationId);
      return;
    }
    const timer = setTimeout(
      () => useChatStore.getState().markViewed(conversationId),
      VIEW_DWELL_MS,
    );
    return () => clearTimeout(timer);
  }, [conversationId, visible, onScreen, newest]);
}
