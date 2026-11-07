/**
 * The leader tab's side of the job streams: the one per-user stream (`userStream.ts`), the run
 * tracker and takeover reconcile, and the per-conversation fallback for a service without
 * `GET /events`. Loaded on demand by `useJobStreams` once the account is ready, so none of it is in
 * the first load.
 */

import { config } from '../env.ts';
import { retryAfterSeconds } from '../api/errors.ts';
import type { AuthProvider } from '../auth/types.ts';
import { useChatStore } from './chatStore.ts';
import { logger } from '../lib/logger.ts';
import { readEventStream } from '../lib/sse.ts';
import { MAX_BACKOFF_MS, backoff, sleep } from '../lib/backoff.ts';
import type { StreamLeader } from './jobStreamLeader.ts';
import { awaitedJobs, checkJob, reconcileAfterTakeover } from './jobReconcile.ts';
import { createJobTracker } from './jobTracker.ts';
import { recentlyGoneJobs, useKnownJobs } from './knownJobs.ts';
import {
  USER_STREAM_KEY,
  newUserStreamMemory,
  runUserStream,
  userStreamAbsent,
  type UserStreamSink,
} from './userStream.ts';
import { refreshActivity } from './activitySync.ts';
import { withReportLink } from './reportLink.ts';
import { runKey } from './runs.ts';
import { isStreamCap } from './userStream.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';

/**
 * Consecutive failed connects before the stream is reported as failing (about 30 s of backoff), so
 * a rollout blip does not raise the indicator but real outages do.
 */
const FAILURES_BEFORE_REPORTING = 4;

/** This tab's health, as it stands, for the followers. Read back from the store rather than
 *  tracked separately, so the note and the indicator cannot disagree. */
function publishHealth(tab: StreamLeader): void {
  const store = useChatStore.getState();
  tab.publish({
    kind: 'health',
    failing: store.jobStreamsFailing,
    throttled: store.jobStreamsThrottled,
  });
}

/**
 * Hold the streams this tab leads until the returned function is called: the user stream, or one
 * stream per watched conversation on a service without it.
 */
export function holdStreams(auth: AuthProvider, joined: StreamLeader): () => void {
  /** The stream this tab holds for each session, so a change to the set moves only what moved. */
  const open = new Map<string, AbortController>();
  let held = false;
  // The leader also asks the run registry about every open run, on a schedule — the read that
  // cannot lose a completion the destructive event claim did (`jobTracker.ts`).
  const tracker = createJobTracker({
    tab: joined,
    getToken: auth,
    getState: useChatStore.getState,
  });

  const drop = (sessionId: string): void => {
    open.get(sessionId)?.abort();
    open.delete(sessionId);
    // A stream nobody watches cannot be failing; clear its indicator.
    useChatStore.getState().setJobStreamFailing(sessionId, false);
  };

  /**
   * Which streams this leader holds: `probing` and `user` hold the one user stream (a service
   * that has it), `sessions` holds one stream per watched conversation (a service that does not).
   */
  let mode: 'user' | 'sessions' = userStreamAbsent() ? 'sessions' : 'user';
  let user: AbortController | null = null;
  /** Where the user stream resumes from, for the length of this tab's leadership. */
  let memory = newUserStreamMemory();
  let reconcileTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * Re-read the snapshot after a gap or a start elsewhere, then ask the registry about every
   * run this browser awaited that the snapshot says has ended. Debounced: a burst of frames is one
   * read.
   */
  const reconcile = (): void => {
    if (reconcileTimer !== undefined) return;
    reconcileTimer = setTimeout(() => {
      reconcileTimer = undefined;
      void (async () => {
        const before = new Set([
          ...Object.keys(useKnownJobs.getState().jobs),
          ...recentlyGoneJobs().map((j) => runKey(j.jobId, j.sessionId)),
        ]);
        const result = await refreshActivity(auth, { force: true });
        if (result.state !== 'ok' || !joined.isLeader()) return;
        const keyOf = (j: { jobId: string; sessionId: string }): string =>
          runKey(j.jobId, j.sessionId);
        const stillOpen = new Set(result.activity.jobs.filter((j) => j.running).map(keyOf));
        const ended = new Map(
          result.activity.jobs.filter((j) => !j.running).map((j) => [keyOf(j), j]),
        );
        // Runs this browser awaited that have ended, and runs the last snapshot had open that
        // this one does not: the ending's frame may have been missed.
        const asked = awaitedJobs(useChatStore.getState());
        const vanished = [...before]
          .filter((key) => !stillOpen.has(key))
          .map((key) => ended.get(key))
          .filter((j): j is NonNullable<typeof j> => j !== undefined)
          .map((j) => ({
            jobId: j.jobId,
            sessionId: j.sessionId,
            startedAt: j.startedAt ?? 0,
            endedAt: j.endedAt ?? null,
          }));
        const byKey = new Map([...vanished, ...asked].map((j) => [keyOf(j), j]));
        await Promise.all(
          [...byKey.values()]
            .filter((j) => ended.has(keyOf(j)))
            .map((j) =>
              checkJob(joined, { ...j, endedAt: ended.get(keyOf(j))?.endedAt ?? null }, auth),
            ),
        );
        tracker.wake();
      })();
    }, 800);
  };

  /**
   * Frames about runs are published in the order they came, though an ending may wait on a read
   * for its report: a start that follows an ending must not overtake it.
   */
  let runFrames: Promise<void> = Promise.resolve();
  const inOrder = (publish: () => Promise<void> | void): void => {
    runFrames = runFrames.then(publish).catch(() => undefined);
  };

  const sink: UserStreamSink = {
    job: (event, sessionId, seq) =>
      inOrder(async () => {
        const enriched = await withReportLink(auth, event, sessionId);
        joined.publish({ kind: 'job', event: enriched, sessionId, ...(seq ? { seq } : {}) });
      }),
    started: (jobId, sessionId, seq) =>
      inOrder(() =>
        joined.publish({ kind: 'job_started', jobId, sessionId, ...(seq ? { seq } : {}) }),
      ),
    awaiting: (event) => {
      joined.publish({ kind: 'awaiting', event });
      // A question opened or closed: the snapshot counts what this person can still answer, and is
      // what a question answered on another device is dropped by.
      reconcile();
    },
    exhibit: (sessionId, event) =>
      joined.publish({
        kind: 'exhibit',
        sessionId,
        ...(event.op === 'deleted' ? { deleted: event.exhibit_id } : {}),
      }),
    refresh: reconcile,
    health: (failing) => {
      useChatStore.getState().setJobStreamFailing(USER_STREAM_KEY, failing);
      publishHealth(joined);
    },
    throttled: () => {
      useChatStore.getState().setJobStreamsThrottled(true);
      publishHealth(joined);
    },
  };

  /**
   * The user stream ended without being closed here: its sign-in could not be renewed. Opening it
   * again on the next election event would repeat the refused request, so it stays closed until
   * this tab stands down and leads again.
   */
  let userGaveUp = false;

  const openUser = (): void => {
    const controller = new AbortController();
    user = controller;
    void runUserStream(auth, controller.signal, memory, sink).then((outcome) => {
      if (user !== controller) return;
      user = null;
      if (outcome === 'ended') userGaveUp = true;
      // No such route: the older service's per-conversation streams take over.
      if (outcome === 'absent') {
        mode = 'sessions';
        sync();
      }
    });
  };

  const closeUser = (): void => {
    user?.abort();
    user = null;
    useChatStore.getState().setJobStreamFailing(USER_STREAM_KEY, false);
  };

  /**
   * Hold exactly the streams the election assigns, driven outside React state so leadership does
   * not re-render `AppShell`. A diff rather than a teardown, to save connects.
   */
  const sync = (): void => {
    const leading = joined.isLeader();
    if (leading && !held) {
      // Taking over: clear failure warnings relayed by the previous leader.
      for (const sessionId of [...useChatStore.getState().jobStreamsFailing]) {
        useChatStore.getState().setJobStreamFailing(sessionId, false);
      }
      publishHealth(joined);
      // Ask the run registry how awaited runs ended: a leader that died before relaying an ending
      // took the only copy. Also runs on the first election at page load.
      void reconcileAfterTakeover(joined, useChatStore.getState(), auth);
      // And what the account is running that this browser did not launch (another tab or
      // device); a service without the route changes nothing.
      void refreshActivity(auth, { force: true });
    }
    if (!leading && held) {
      // Stood down: the next leader starts from the tail and reads the snapshot itself.
      closeUser();
      userGaveUp = false;
      memory = newUserStreamMemory();
      mode = userStreamAbsent() ? 'sessions' : 'user';
    }
    held = leading;
    if (held) tracker.start();
    else tracker.stop();
    if (held && mode === 'user' && user === null && !userGaveUp) openUser();
    const wanted = held && mode === 'sessions' ? joined.watched() : [];
    for (const sessionId of [...open.keys()]) if (!wanted.includes(sessionId)) drop(sessionId);
    for (const sessionId of wanted) {
      if (open.has(sessionId)) continue;
      const controller = new AbortController();
      open.set(sessionId, controller);
      void openStream(sessionId, auth, controller, joined);
    }
  };

  const unsubscribe = joined.subscribe(sync);
  sync();
  // A tab brought back to the front asks sooner than the stretched gaps of a hidden one.
  const onVisible = (): void => tracker.wake();
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    document.removeEventListener('visibilitychange', onVisible);
    tracker.stop();
    unsubscribe();
    closeUser();
    clearTimeout(reconcileTimer);
    for (const sessionId of [...open.keys()]) drop(sessionId);
  };
}

async function openStream(
  sessionId: string,
  auth: AuthProvider,
  controller: AbortController,
  tab: StreamLeader,
): Promise<void> {
  let attempt = 0;
  let consecutive429 = 0;
  let reauthed = false;
  /** Connects that produced no frame, in a row. Reset by a frame, never by a connect. */
  let failures = 0;

  /**
   * Record a connect that delivered nothing: log every attempt (the pattern helps an operator),
   * flag the store once past the threshold.
   */
  const failed = (reason: string, status?: number): void => {
    failures += 1;
    logger.warn('jobstream.connect_failed', {
      sessionId,
      reason,
      ...(status ? { status } : {}),
      attempt: failures,
    });
    if (failures >= FAILURES_BEFORE_REPORTING) {
      useChatStore.getState().setJobStreamFailing(sessionId, true);
      publishHealth(tab);
    }
  };

  /** A frame arrived, so this stream is doing its job. */
  const delivering = (): void => {
    // A connection that delivered proves its credential, so the one-shot re-auth is re-armed for
    // the next 401.
    reauthed = false;
    if (failures === 0) return;
    failures = 0;
    useChatStore.getState().setJobStreamFailing(sessionId, false);
    publishHealth(tab);
  };

  while (!controller.signal.aborted) {
    try {
      const token = await auth.getAccessToken();
      const res = await fetch(
        `${config.apiBase}/sessions/${encodeURIComponent(sessionId)}/events`,
        {
          signal: controller.signal,
          cache: 'no-store',
          headers: {
            accept: 'text/event-stream',
            [CSRF_HEADER]: CSRF_VALUE,
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        },
      );

      // A 429 is either the stream cap or the request limiter. The limiter sends `Retry-After`;
      // honour it without counting it against the stream budget. Two consecutive cap refusals mean
      // another window holds streams: drop to one stream for the life of the page (no recovery, to
      // avoid oscillating).
      if (res.status === 429) {
        // The header's presence picks the branch; parsing only supplies the number (as in
        // `errorFromStatus`).
        const header = res.headers.get('retry-after');
        if (header?.trim() && !isStreamCap(res.headers)) {
          // Present but unreadable: use the backoff, never `sleep(0)`.
          const wait = retryAfterSeconds(header);
          // Limiter refusals count as failed connects; past the reporting threshold the backoff
          // replaces the header's wait. `jobStreamsThrottled` is not set (that is about the stream
          // cap).
          attempt += 1;
          failed('rate_limited', 429);
          if (failures >= FAILURES_BEFORE_REPORTING || wait === null) {
            await backoff(attempt, controller.signal);
          } else {
            // Capped at the backoff ceiling, so a stray header cannot switch push-back off for an
            // hour.
            await sleep(Math.min(wait * 1_000, MAX_BACKOFF_MS), controller.signal);
          }
          continue;
        }
        // Cap refusals are counted and reported like any other failure.
        consecutive429 += 1;
        if (consecutive429 >= 2) {
          useChatStore.getState().setJobStreamsThrottled(true);
          publishHealth(tab);
        }
        attempt += 1;
        failed('stream_cap', 429);
        // Wait at least the backoff ceiling for a cap refusal (slots are held elsewhere); `attempt`
        // still counts failures.
        await backoff(Math.max(attempt, 6), controller.signal);
        continue;
      }
      consecutive429 = 0;

      // A 401 is not a transport failure: ask the provider to recover once; if it cannot, stop
      // watching (the turn path will prompt sign-in).
      if (res.status === 401) {
        // `handleUnauthorized` may reject (the dev provider does, with an actionable message), so
        // catch it here rather than as a transport error. Asked at most once per rejection.
        let recovered = false;
        if (!reauthed) {
          try {
            recovered = await auth.handleUnauthorized();
          } catch {
            // A provider that cannot even attempt recovery has answered the question: it cannot.
            recovered = false;
          }
        }
        // Check for abort before the store write, or a stale indicator could be left on an
        // unwatched session.
        if (controller.signal.aborted) return;
        if (reauthed || !recovered) {
          logger.warn('jobstream.unauthorized', { sessionId });
          // A permanent stop: raise the indicator now, not after the failure threshold.
          useChatStore.getState().setJobStreamFailing(sessionId, true);
          publishHealth(tab);
          return;
        }
        reauthed = true;
        continue;
      }

      if (!res.ok || !res.body) {
        attempt += 1;
        failed('status', res.status);
        await backoff(attempt, controller.signal);
        continue;
      }

      // Whether this connection delivered anything (see the close handling).
      let sawFrame = false;
      for await (const frame of readEventStream(res.body)) {
        sawFrame = true;
        // A frame arrived (usable or not), so the connection works: reset the backoff.
        attempt = 0;
        delivering();
        if (!frame.event) continue;
        const event = frame.event;
        try {
          // Both job endings: a job failing after the turn is what this stream is for.
          if (event.type === 'job_completed' || event.type === 'job_failed') {
            // The event has no session id; attach the stream's. `publish` so other windows get it.
            tab.publish({ kind: 'job', event, sessionId });
          } else if (event.type === 'awaiting_answer') {
            // A durable request opening or expiring, into its own slice; an expiry removes the
            // badge.
            tab.publish({ kind: 'awaiting', event });
          } else if (event.type === 'exhibit') {
            // A human's artefact revision, pin or delete, published since this tab may hold the
            // only stream.
            tab.publish({
              kind: 'exhibit',
              sessionId,
              ...(event.op === 'deleted' ? { deleted: event.exhibit_id } : {}),
            });
          }
        } catch {
          // one bad frame is not worth dropping the stream
        }
      }

      // The body ended without error (pod restart, proxy close): reconnect with backoff, never
      // immediately.
      if (controller.signal.aborted) return;
      attempt += 1;
      // A close with no frame ever delivered is a failure; a healthy stream's ordinary reconnect is
      // not.
      if (!sawFrame) failed('closed');
      await backoff(attempt, controller.signal);
    } catch {
      if (controller.signal.aborted) return;
      attempt += 1;
      // `fetch` itself threw: DNS, TLS, a refused connection. Indistinguishable here and worth
      // distinguishing in the log only by the fact that it is not a status.
      failed('transport');
      await backoff(attempt, controller.signal);
    }
  }
}
