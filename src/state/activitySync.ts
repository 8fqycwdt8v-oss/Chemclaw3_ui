/**
 * The account-wide activity snapshot (`GET /activity`) in this browser: the runs it reports feed
 * the same tracker and status model as the ones this tab launched, the conversations it says have a
 * turn running elsewhere show as answering, and the last snapshot is kept for the activity board.
 *
 * Read when this tab takes over the job streams, after any gap in the user stream, while the
 * activity board is open, and gently by every visible tab (`pollActivity`): a turn starting or
 * ending in another tab or on another device is not on the user stream, so this is how it shows. A
 * service without the route leaves everything as the local view built it.
 */

import {
  fetchActivity,
  resetActivityProbe,
  type Activity,
  type ActivityResult,
} from '../api/activity.ts';
import type { TokenGetter } from '../api/client.ts';
import { sleep } from '../lib/backoff.ts';
import { resetWithHistory } from './chatStore.ts';
import { useActivitySnapshot, useKnownJobs } from './knownJobs.ts';
import { markProjectsUnavailable } from './projects.ts';

export { useActivitySnapshot };

/** The gap between reads in a visible tab. */
export const ACTIVITY_POLL_MS = 25_000;

/** The gap right after this person sent something, when a turn is most likely to be starting. */
export const ACTIVITY_POLL_FAST_MS = 6_000;

/** How long after a send the quick gap lasts. */
export const ACTIVITY_FAST_WINDOW_MS = 45_000;

/** No two unforced reads start closer than this: a poll, a board mount and a tab switch share one. */
export const ACTIVITY_MIN_GAP_MS = 5_000;

/** The longest a run of failed reads stretches the gap to. */
export const ACTIVITY_MAX_BACKOFF_MS = 5 * 60_000;

/** The server clock of the last read, passed back as `since` so no finished run falls between two. */
let lastGeneratedAt: string | null = null;

let inFlight: Promise<ActivityResult> | null = null;
/** When the newest snapshot this tab holds came back, whoever read it. */
let appliedAt = 0;
let shareSink: ((activity: Activity, readAt: number, at: number) => void) | null = null;
let fastUntil = 0;
/** When the last read started, and how many in a row did not give a snapshot. */
let lastStartedAt = 0;
let failuresInARow = 0;

/** Forget the cursor and any read in flight (a sign-out, a test). */
export function resetActivitySync(): void {
  lastGeneratedAt = null;
  inFlight = null;
  fastUntil = 0;
  lastStartedAt = 0;
  appliedAt = 0;
  failuresInARow = 0;
  resetActivityProbe();
}
resetWithHistory(resetActivitySync);

/**
 * Where a snapshot this tab read goes next, so the account's other tabs take it instead of reading
 * their own (`null` to stop). Set by the tab's election membership.
 */
export function setActivityShare(
  sink: ((activity: Activity, readAt: number, at: number) => void) | null,
): void {
  shareSink = sink;
}

/**
 * Take a snapshot another tab read. Ignored unless it is newer than the one held, which also makes
 * the tab's own broadcast, delivered back to it, a no-op. It counts as a read here: the next
 * unforced read within `ACTIVITY_MIN_GAP_MS` of it is answered from it.
 */
export function adoptSharedActivity(activity: Activity, readAt: number, at: number): void {
  if (at <= appliedAt) return;
  appliedAt = at;
  lastStartedAt = Math.max(lastStartedAt, at);
  if (activity.generatedAt) lastGeneratedAt = activity.generatedAt;
  useKnownJobs.getState().ingestActivity(activity, Date.now(), readAt);
  useActivitySnapshot.setState({ result: { state: 'ok', activity }, at });
}

/**
 * Ask once, and apply it only if the service gave a snapshot: an absence must not wipe known runs.
 * Callers arriving while a read is in flight share it (a takeover and a `stream_ready` ask within
 * the same moment).
 */
export function refreshActivity(
  auth: TokenGetter,
  options: { force?: boolean } = {},
): Promise<ActivityResult> {
  // A caller that does not need a fresher answer than the last one gets that one. The reasons to
  // force are events (a takeover, a frame that names a change, a message just sent).
  const last = useActivitySnapshot.getState();
  if (
    !inFlight &&
    !options.force &&
    last.result &&
    Date.now() - lastStartedAt < ACTIVITY_MIN_GAP_MS
  ) {
    return Promise.resolve(last.result);
  }
  inFlight ??= (async () => {
    lastStartedAt = Date.now();
    // Before the request goes out: a question a frame named after this moment may be newer than
    // the answer, and is not the snapshot's to drop.
    const readAt = Date.now();
    const result = await fetchActivity(auth, { since: lastGeneratedAt });
    if (result.state === 'ok') {
      // Only a read that is further on moves the mark, so a late answer cannot rewind it.
      if (result.activity.generatedAt) lastGeneratedAt = result.activity.generatedAt;
      useKnownJobs.getState().ingestActivity(result.activity, Date.now(), readAt);
      appliedAt = Date.now();
      shareSink?.(result.activity, readAt, appliedAt);
    }
    failuresInARow = result.state === 'failed' ? failuresInARow + 1 : 0;
    if (result.state === 'absent' && result.nonDurable) markProjectsUnavailable();
    useActivitySnapshot.setState({ result, at: Date.now() });
    return result;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** The next read comes soon, for a while: something was just sent. */
export function nudgeActivity(now = Date.now()): void {
  fastUntil = now + ACTIVITY_FAST_WINDOW_MS;
}

/** The gap before the next read. */
export function activityGap(now = Date.now()): number {
  const base = now < fastUntil ? ACTIVITY_POLL_FAST_MS : ACTIVITY_POLL_MS;
  // A service that errors or limits is asked less often, not more.
  return Math.min(base * 2 ** Math.min(failuresInARow, 8), Math.max(base, ACTIVITY_MAX_BACKOFF_MS));
}

/**
 * Read now and then at `activityGap` until aborted. Skipped while the document is hidden (the
 * caller restarts it when the tab comes back). A service without the route is asked no more than
 * `fetchActivity`'s recheck allows, so the loop costs nothing against it.
 */
export async function pollActivity(
  auth: TokenGetter,
  signal: AbortSignal,
  options: { hidden?: () => boolean } = {},
): Promise<void> {
  const hidden = options.hidden ?? (() => typeof document !== 'undefined' && document.hidden);
  while (!signal.aborted) {
    if (!hidden()) await refreshActivity(auth);
    await sleep(activityGap(), signal);
  }
}
