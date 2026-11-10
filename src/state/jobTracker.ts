/**
 * Knowing that a calculation finished without depending on being told.
 *
 * The push of a run's ending is a destructive claim shared with the model's next turn, so it can be
 * lost; `GET /jobs/{id}` is a read of the run registry that can be repeated. The tracker asks it for
 * every run this browser knows is open (launched in any transcript, or reported by `/activity`) and
 * publishes an ending exactly as the stream would, so events stay the fast path and this is the one
 * that cannot lose one. Only the tab that leads the job streams runs it: `publish` reaches the others.
 *
 * Bounds: first read after 15 s, then 30 s, 60 s, every 2 min; a run the registry does not know is
 * asked ever more rarely; at most `MAX_POLLS_PER_MINUTE` reads a minute, oldest overdue first; a rate
 * limit pauses all; a hidden tab asks at most once a minute rather than not at all, because an
 * ending that lands while the person is away is the one worth a notification.
 */

import type { TokenGetter } from '../api/client.ts';
import { ApiError } from '../api/errors.ts';
import { awaitedJobs, checkJob, type AwaitedJob } from './jobReconcile.ts';
import { recentlyGoneJobs, useKnownJobs } from './knownJobs.ts';
import { closedBy, feedEndings, runKey } from './runs.ts';
import type { ChatState } from './chatStore.ts';
import type { StreamLeader } from './jobStreamLeader.ts';

/** Gaps between reads of one run: after launch, then after each read, the last one repeating. */
export const POLL_CADENCE_MS: readonly number[] = [15_000, 30_000, 60_000, 120_000];

/**
 * Reads in any 60 s window, across all runs. The service's per-principal limit is 120 a minute for
 * everything the page does; this leaves the rest of it alone.
 */
export const MAX_POLLS_PER_MINUTE = 30;

/** The gap for a hidden tab: nothing is on screen to update, only an ending to catch. */
export const HIDDEN_POLL_FLOOR_MS = 60_000;

/** How long a rate limit with no `Retry-After` pauses the tracker. */
const RATE_LIMIT_PAUSE_MS = 60_000;

/** Reads of a run the registry does not know before it is asked about only every ten minutes. */
const NOT_FOUND_BEFORE_SLOW = 5;
const NOT_FOUND_GAP_MS = 10 * 60_000;

/** The longest the loop sleeps with nothing due, so a run launched since is picked up. */
const IDLE_SCAN_MS = 5_000;

export interface JobTrackerDeps {
  /** The leader's membership: endings go out through `publish`. */
  tab: StreamLeader;
  getToken: TokenGetter;
  getState: () => ChatState;
  getJob?: Parameters<typeof checkJob>[3];
  now?: () => number;
  isHidden?: () => boolean;
}

export interface JobTracker {
  /** Begin asking. Idempotent. */
  start(): void;
  /** Stop asking and forget the schedule (leadership lost, sign-out). Idempotent. */
  stop(): void;
  /** Re-read what is tracked and what is due now (the tab became visible, a run was added). */
  wake(): void;
  /** The runs currently on the schedule. For tests and diagnostics. */
  tracked(): readonly AwaitedJob[];
}

interface Entry {
  job: AwaitedJob;
  /** Reads so far, which picks the next gap. */
  polls: number;
  notFound: number;
  nextAt: number;
}

export function createJobTracker(deps: JobTrackerDeps): JobTracker {
  const clock = deps.now ?? Date.now;
  const hiddenNow = deps.isHidden ?? (() => typeof document !== 'undefined' && document.hidden);
  const entries = new Map<string, Entry>();
  /** When each of the last minute's reads began. */
  let recent: number[] = [];
  let pausedUntil = 0;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Reads in flight, so a wake does not ask about the same run twice. */
  const inFlight = new Set<string>();

  /** Every run to ask about: launched in a transcript, or reported by the activity snapshot. */
  function wanted(): AwaitedJob[] {
    const state = deps.getState();
    const byId = new Map<string, AwaitedJob>();
    for (const job of awaitedJobs(state, clock(), Number.POSITIVE_INFINITY)) {
      byId.set(runKey(job.jobId, job.sessionId), job);
    }
    const ended = feedEndings(state.jobFeed);
    const open = Object.values(useKnownJobs.getState().jobs);
    // A run the last snapshot stopped listing may have ended since: ask until it is seen to.
    for (const record of [...open, ...recentlyGoneJobs(clock())]) {
      const key = runKey(record.jobId, record.sessionId);
      // An ending seen after the launch closes it; one before it was an earlier run, and this one
      // is still to be asked about.
      if (byId.has(key) || closedBy(ended.get(key), record.startedAt)) continue;
      byId.set(key, {
        jobId: record.jobId,
        sessionId: record.sessionId,
        startedAt: record.startedAt,
      });
    }
    return [...byId.values()];
  }

  /** The wait after `polls` reads, `notFound` of them in a row unknown to the registry. */
  function gap(polls: number, notFound: number): number {
    const base =
      notFound >= NOT_FOUND_BEFORE_SLOW
        ? NOT_FOUND_GAP_MS
        : (POLL_CADENCE_MS[Math.min(polls, POLL_CADENCE_MS.length - 1)] as number);
    return hiddenNow() ? Math.max(base, HIDDEN_POLL_FLOOR_MS) : base;
  }

  /** Bring the schedule in line with what is wanted: add new runs, drop the ones that ended. */
  function reconcile(): void {
    const now = clock();
    const current = new Map(wanted().map((job) => [runKey(job.jobId, job.sessionId), job]));
    for (const id of [...entries.keys()]) if (!current.has(id)) entries.delete(id);
    for (const [id, job] of current) {
      if (entries.has(id)) continue;
      // First read a cadence after the run was first seen, not after it launched: a transcript
      // reloaded with a six-hour-old launch is asked about now only if the takeover reconcile did.
      entries.set(id, {
        job,
        polls: 0,
        notFound: 0,
        nextAt: now + gap(0, 0),
      });
    }
  }

  function allowance(now: number): number {
    recent = recent.filter((at) => now - at < 60_000);
    return Math.max(0, MAX_POLLS_PER_MINUTE - recent.length);
  }

  async function readOne(entry: Entry): Promise<void> {
    const id = runKey(entry.job.jobId, entry.job.sessionId);
    inFlight.add(id);
    let notFound = false;
    let limited: number | null = null;
    const result = await checkJob(deps.tab, entry.job, deps.getToken, deps.getJob, (error) => {
      // A 404 (not heard of yet) and a 403 (a shared run this person may not read) are both a run
      // the registry will not tell us about: asked rarely, never taken for an ending.
      if (error instanceof ApiError && ['session_not_found', 'forbidden'].includes(error.kind)) {
        notFound = true;
      }
      if (error instanceof ApiError && (error.kind === 'rate_limited' || error.status === 429)) {
        limited =
          error.retryAfterSeconds > 0 ? error.retryAfterSeconds * 1_000 : RATE_LIMIT_PAUSE_MS;
      }
    });
    inFlight.delete(id);
    if (!running) return;
    if (result === 'ended') {
      entries.delete(id);
      useKnownJobs.getState().forget(entry.job.jobId, entry.job.sessionId);
      return;
    }
    entry.polls += 1;
    entry.notFound = notFound ? entry.notFound + 1 : 0;
    entry.nextAt = clock() + gap(entry.polls, entry.notFound);
    if (limited !== null) pausedUntil = clock() + limited;
  }

  async function pass(): Promise<void> {
    timer = null;
    if (!running) return;
    reconcile();
    const now = clock();
    if (now >= pausedUntil) {
      const due = [...entries.values()]
        .filter(
          (entry) =>
            entry.nextAt <= now && !inFlight.has(runKey(entry.job.jobId, entry.job.sessionId)),
        )
        // Longest overdue first, so a backlog drains in the order it built up.
        .sort((a, b) => a.nextAt - b.nextAt)
        .slice(0, allowance(now));
      recent.push(...due.map(() => now));
      await Promise.all(due.map(readOne));
    }
    if (running) schedule();
  }

  function schedule(): void {
    if (timer !== null) clearTimeout(timer);
    const now = clock();
    let next = now + IDLE_SCAN_MS;
    for (const entry of entries.values()) next = Math.min(next, entry.nextAt);
    // Out of allowance or paused: wake when that clears, not in a spin.
    if (now < pausedUntil) next = Math.max(next, pausedUntil);
    else if (allowance(now) === 0 && recent[0] !== undefined)
      next = Math.max(next, recent[0] + 60_000);
    timer = setTimeout(() => void pass(), Math.max(1_000, next - now));
  }

  return {
    start() {
      if (running) return;
      running = true;
      reconcile();
      schedule();
    },
    stop() {
      running = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      entries.clear();
      recent = [];
      pausedUntil = 0;
    },
    wake() {
      if (!running) return;
      reconcile();
      // Coming back to a visible tab: anything whose gap was stretched for hiding is asked soon.
      if (!hiddenNow()) {
        const now = clock();
        for (const entry of entries.values()) {
          entry.nextAt = Math.min(entry.nextAt, now + (POLL_CADENCE_MS[0] as number));
        }
      }
      schedule();
    },
    tracked: () => [...entries.values()].map((entry) => entry.job),
  };
}
