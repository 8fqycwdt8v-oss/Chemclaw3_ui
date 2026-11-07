/**
 * Hold the account's job streams so a completion is seen wherever the chemist is.
 *
 * - One tab per account holds them (`src/state/jobStreamLeader.ts`), because the backend caps event
 *   streams per user (429 beyond it). Every tab declares what it wants watched; only the leader
 *   opens.
 * - **The user stream** (`GET /events`, `src/state/userStream.ts`) is the way: one non-destructive,
 *   resumable stream for every conversation, using one of the per-user slots. The leader opens it
 *   first.
 * - **The fallback** is `GET /sessions/{id}/events` for the active conversation and the most
 *   recent ones, used only when the service answers the user stream with no such route. That claim
 *   is destructive and shared with the model, so a missed event is expected, not an error; the
 *   budget only ever moves down.
 * - A silent stream stays open; only the connect phase is bounded.
 */

import { useEffect, useRef, useState } from 'react';
import { exhibitPushed } from '../state/exhibitEvents.ts';
import { useAuth } from '../auth/AuthContext.tsx';
import { useChatStore } from '../state/chatStore.ts';
import { logger } from '../lib/logger.ts';
import { MAX_PARALLEL_TURNS, activityAt, interruptedKey } from '../state/turns.ts';
import { hasOpenJobs } from '../state/conversationStatus.ts';
import type { Conversation } from '../state/types.ts';
import type { ChatState } from '../state/chatStore.ts';
import { sessionIdOf } from '../../shared/events.ts';
import { createStreamLeader, type Note, type StreamLeader } from '../state/jobStreamLeader.ts';
import { adoptSharedActivity, setActivityShare } from '../state/activitySync.ts';
import { useKnownJobs } from '../state/knownJobs.ts';
import { setLeaderCheck } from '../state/notifyEvents.ts';

/**
 * Sessions watched at once, per account: the active conversation plus two recent ones, under the
 * service's `service_max_event_streams_per_user` (default 5). The 429 path remains the backstop for
 * a tab that briefly believes it leads or a browser without `BroadcastChannel`.
 */
export const MAX_JOB_STREAMS = 3;

/**
 * The service's per-user cap on open event and watch streams (`service_max_event_streams_per_user`).
 * A reattach to a running turn (`GET /turn/stream`) takes one of these slots, so after a reload the
 * job streams make room for the turns about to be followed rather than racing them for the cap.
 */
export const SERVICE_STREAM_CAP = 5;

/**
 * How many per-conversation job streams the account may hold: the usual few, fewer while turns are
 * being followed, one when this tab has been told it is over its share. A primitive, so
 * subscribing to it costs nothing per token.
 *
 * It budgets the fallback. The user stream is one more slot of the same five and replaces those
 * streams rather than adding to them, so with it open the account holds 1 plus the turns being
 * followed (at most `MAX_PARALLEL_TURNS`), which never exceeds the cap.
 */
export function eventStreamBudget(s: ChatState): number {
  if (s.jobStreamsThrottled) return 1;
  const watching = Object.values(s.turns).filter((turn) => turn.watching).length;
  const key = interruptedKey(s);
  const pending = key ? key.split(',').length : 0;
  const reserved = Math.min(MAX_PARALLEL_TURNS, Math.max(watching, pending));
  return Math.max(1, Math.min(MAX_JOB_STREAMS, SERVICE_STREAM_CAP - reserved));
}

/**
 * How long a tab must stay hidden before it counts as backgrounded, so alt-tabbing does not churn
 * streams.
 */
const HIDDEN_GRACE_MS = 30_000;

/**
 * Whether this tab has been hidden long enough; a hook so the change re-runs the store projection.
 */
function useBackgrounded(): boolean {
  const [backgrounded, setBackgrounded] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const clear = (): void => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    const onChange = (): void => {
      clear();
      // Coming back is immediate; going away waits out the grace period. Down slowly, up at once.
      if (!document.hidden) setBackgrounded(false);
      else timer = setTimeout(() => setBackgrounded(true), HIDDEN_GRACE_MS);
    };
    onChange();
    document.addEventListener('visibilitychange', onChange);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', onChange);
    };
  }, []);

  return backgrounded;
}

/**
 * The sessions to watch, as one comma-joined string: a primitive, so a zustand selector re-renders
 * only when the set changes. Exported so tests can pin that a token flush does not move it.
 */
export function watchedSessionKey(s: ChatState, backgrounded = false): string {
  // `jobStreamsThrottled` (irreversible, this tab over its share) or `backgrounded` (reversible)
  // each cut to one stream. `backgrounded` defaults to false.
  const budget = backgrounded ? 1 : eventStreamBudget(s);
  const activeId = s.activeId;
  const working = (c: Conversation): boolean => s.turns[c.id] !== undefined || hasOpenJobs(c);
  const candidates = Object.values(s.conversations)
    .filter((c) => c.sessionId)
    // A conversation nobody has sent in has no job to report. This predicate is also what keeps
    // `warmSession` from inflating the stream count: warming gives a session, not a turn.
    .filter((c) => c.messages.length > 0 || c.id === activeId)
    .sort((a, b) => {
      if (a.id === activeId) return -1; // the active conversation is always watched
      if (b.id === activeId) return 1;
      // Then the ones with work in flight — a running turn or an open run — over merely recent
      // ones: the stream is for the ending that has not happened yet.
      if (working(a) !== working(b)) return working(a) ? -1 : 1;
      return activityAt(b) - activityAt(a);
    })
    .slice(0, budget)
    .map((c) => c.sessionId as string);
  return [...new Set(candidates)].join(',');
}

/**
 * Apply one note — from this tab's streams or the leader's — to the store. The single path, so
 * followers and leader cannot diverge.
 */
function applyNote(note: Note): void {
  const store = useChatStore.getState();
  switch (note.kind) {
    case 'job':
      // Idempotent on the run, so duplicates across a takeover cost nothing.
      store.pushJobFinished(
        note.event,
        note.sessionId,
        note.backlog === true,
        note.seq ?? null,
        note.relaunch === true,
      );
      return;
    case 'job_started':
      store.supersedeJob(note.jobId, note.sessionId, note.seq ?? null);
      return;
    case 'awaiting':
      store.noteAwaiting(note.event);
      // Which conversation the question is in, when the frame says (an older service does not).
      useKnownJobs
        .getState()
        .noteAwaitingRequest(
          note.event.request_id,
          sessionIdOf(note.event),
          note.event.state === 'waiting',
        );
      return;
    case 'exhibit':
      // Refetch, never open: a push is somebody else's act, not an answer to a question this
      // reader asked, so it must not take a column of their screen. See `exhibitPushed`.
      exhibitPushed(note.sessionId, note.deleted);
      return;
    case 'activity':
      adoptSharedActivity(note.activity, note.readAt, note.at);
      return;
    case 'health': {
      // A follower holds no streams; relay the leader's failure state so the warning still shows.
      // Applied as a diff.
      for (const sessionId of store.jobStreamsFailing) {
        if (!note.failing.includes(sessionId)) store.setJobStreamFailing(sessionId, false);
      }
      for (const sessionId of note.failing) store.setJobStreamFailing(sessionId, true);
      // Reported, not adopted: another tab's throttle drives the indicator but never this tab's
      // irreversible flag.
      store.setJobStreamsThrottledElsewhere(note.throttled);
      return;
    }
  }
}

export function useJobStreams(): void {
  const { auth, ready } = useAuth();

  // Subscribe to a primitive projection (the watched-session key), not the conversations map, so
  // per-token store writes do not re-render `AppShell`.
  const backgrounded = useBackgrounded();
  // Re-projects on visibility change, trimming and restoring streams.
  const watchKey = useChatStore((s) => watchedSessionKey(s, backgrounded));
  /**
   * How many streams the account may hold. A hidden tab trims what it asks for, not what the
   * account holds; only `jobStreamsThrottled` cuts the budget.
   */
  const budget = useChatStore(eventStreamBudget);

  /**
   * This tab's election membership for the life of the hook (mounted once by `AppShell`). A ref,
   * created lazily so StrictMode's remount does not hold an election against itself.
   */
  const membership = useRef<StreamLeader | null>(null);
  const tab = (): StreamLeader =>
    (membership.current ??= createStreamLeader(applyNote, useChatStore.getState().viewer));
  // Notifications for a run's ending come from this tab only while it leads.
  useEffect(() => {
    setLeaderCheck(() => membership.current?.isLeader() ?? true);
    return () => setLeaderCheck(() => true);
  }, []);
  useEffect(
    () => () => {
      membership.current?.close();
      membership.current = null;
    },
    [],
  );
  // Whatever this tab reads of the account's activity, the others take.
  useEffect(() => {
    if (!ready) return;
    setActivityShare((activity, readAt, at) =>
      tab().publish({ kind: 'activity', activity, readAt, at }),
    );
    return () => setActivityShare(null);
  }, [ready]);

  // Asking is not opening: every tab declares its interest; only the leader opens streams.
  useEffect(() => {
    if (!ready) return;
    tab().declare(watchKey ? watchKey.split(',').filter(Boolean) : [], budget);
  }, [watchKey, budget, ready]);

  useEffect(() => {
    if (!ready) return;
    const joined = tab();
    // The leader's machinery is its own chunk: a follower never needs it, and none of it is on the
    // path to first paint.
    let disposed = false;
    let stop: (() => void) | undefined;
    void import('../state/leaderStreams.ts')
      .then((m) => {
        if (!disposed) stop = m.holdStreams(auth, joined);
      })
      .catch((error: unknown) => {
        // A chunk that did not load (offline, a release in between) leaves this tab without the
        // streams until the next load; the local view and the snapshot poll still work.
        logger.warn('jobstream.chunk_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [auth, ready]);
}
