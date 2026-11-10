/**
 * Tell a chemist who is not looking at the conversation that work finished there.
 *
 * Channels: the tab title count and the icon's dot (always, no permission), an in-app toast when
 * the tab is in front but the work belongs to another conversation, and a desktop notification
 * when the tab is in the background and they opted in (`notifyEvents.ts` decides which). This hook
 * never calls `requestPermission()`: an unprompted dialog risks a permanent `denied`, so the request
 * happens on an explicit opt-in click (the notifications panel). Here we only read `Notification.permission`.
 * It is the one writer of `document.title` and of the tab icon.
 */

import { useEffect } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { attentionKey, type IconBadge } from '../state/conversationStatus.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
import { deliver, eventForJob, eventForTurn } from '../state/notifyEvents.ts';
import { useDocumentVisible } from '../lib/visibility.ts';

/** How many told events one page remembers; a repeat of an older one is a duplicate delivery. */
const MAX_TOLD = 500;

const BASE_TITLE = 'Chemclaw — process & analytical development assistant';

/**
 * The tab's title: what needs the person and what is new, each with its real number. Never a
 * capped count: "9+" hides whether it is ten or ninety.
 */
export function tabTitle(needs: number, fresh: number): string {
  const parts = [needs > 0 ? `${needs} need you` : '', fresh > 0 ? `${fresh} new` : ''].filter(
    Boolean,
  );
  return parts.length > 0 ? `(${parts.join(' · ')}) Chemclaw` : BASE_TITLE;
}

export function useJobNotifications(): void {
  // Conversations with news — an answer, a failure, a question — not jobs: three completions in
  // one conversation are one place to go. Reading is per conversation (`useMarkViewed`), so
  // surfacing the tab does not clear what was never opened.
  const visible = useDocumentVisible();
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const key = useChatStore((s) => attentionKey(s, visible));
  const [needsText = '0', freshText = '0', badgeText = ''] = key.split('.');
  const needs = Number(needsText);
  const fresh = Number(freshText);
  const badge = (badgeText || null) as IconBadge | null;

  // A completion with no conversation to open is read by surfacing the tab, and only then: not on
  // focus alone, so alt-tabbing past a window does not clear a count the reader never looked at.
  useEffect(() => {
    const onVisible = (): void => {
      if (!document.hidden) useChatStore.getState().markDetachedJobsSeen();
    };
    onVisible();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  // The one place that writes document.title. Keep it that way, or two writers will fight.
  useEffect(() => {
    document.title = tabTitle(needs, fresh);
    return () => {
      document.title = BASE_TITLE;
    };
  }, [needs, fresh]);

  // And of the tab icon: a dot while anything is waiting, whose colour and shape say what kind.
  // Drawn by a chunk fetched the first time.
  useEffect(() => {
    if (badge) void import('../lib/faviconBadge.ts').then((m) => m.setFaviconBadge(badge));
    else if (badged) void import('../lib/faviconBadge.ts').then((m) => m.setFaviconBadge(null));
    badged = badge !== null;
  }, [badge]);

  // The events themselves, outside React: a token flush must not render this hook's owner.
  useEffect(() => {
    // When this page started caring: feed items older than this are backlog, not news (a
    // background-restored tab would otherwise fire one per persisted unseen run). The backlog
    // still shows in `document.title`. `receivedAt` is when THIS client took delivery, so the
    // comparison is against one clock.
    const startedAt = Date.now();
    const told = new Set<string>();
    /** Remember an event as told; the oldest are forgotten past a bound. */
    const tell = (tag: string): boolean => {
      if (told.has(tag)) return false;
      told.add(tag);
      if (told.size > MAX_TOLD) {
        const oldest = told.values().next().value;
        if (oldest !== undefined) told.delete(oldest);
      }
      return true;
    };
    return useChatStore.subscribe((s, prev) => {
      if (s.turns !== prev.turns) {
        for (const [id, ended] of Object.entries(prev.turns)) {
          if (s.turns[id]) continue;
          const conv = s.conversations[id];
          const event = conv ? eventForTurn(conv, ended.messageId) : null;
          if (!event || !tell(event.tag)) continue;
          deliver(event);
        }
      }
      if (s.jobFeed !== prev.jobFeed) {
        for (const item of s.jobFeed) {
          if (item.seen || item.dismissed || item.receivedAt < startedAt) continue;
          const event = eventForJob(item);
          if (!event || !tell(event.tag)) continue;
          deliver(event);
        }
      }
    });
  }, []);
}

/** Whether the icon currently carries the dot, so a clear is only asked for after one was set. */
let badged = false;
