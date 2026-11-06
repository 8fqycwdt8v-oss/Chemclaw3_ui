/**
 * The account-wide activity snapshot (`GET /activity`).
 *
 * The response is typed by the pinned contract (`ActivityOut`); this module flattens it into the
 * shape the status layer reads. A service without the route (404, 405, 501) is `absent`, not an
 * error: callers derive status from what this browser already knows (`conversationStatus`,
 * `jobTracker`) and the surfaces that need the snapshot stay hidden.
 */

import { config } from '../env.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';
import type { ActivityJobOut, ActivityOut, SessionActivityOut } from '../../shared/wire.ts';
import { tokenFrom, type TokenGetter } from './client.ts';

/** One conversation with something live or recent, as the snapshot reports it. */
export interface ActivitySession {
  sessionId: string;
  /** A turn is running or detached on the service, whichever tab or device started it. */
  turnRunning: boolean;
  /** Durable runs still open for this session. */
  jobsRunning: number;
  /** Questions in it that wait on this person. */
  awaiting: number;
  /** This person's messages waiting for the running turn to end. */
  queued: number;
}

/** One durable run in the snapshot. */
export interface ActivityJob {
  jobId: string;
  sessionId: string;
  kind: string;
  planStep: string | null;
  /** Epoch milliseconds the run started, or `null` when the service did not say (or said nonsense). */
  startedAt: number | null;
  /** Whether the run is still open: it came under `jobs_running`, not `jobs_finished`. */
  running: boolean;
  /** Epoch milliseconds the run ended, for a finished one the service dated. */
  endedAt?: number | null;
}

export interface Activity {
  sessions: ActivitySession[];
  jobs: ActivityJob[];
  /**
   * The service's clock at the read (`generated_at`), passed back as `since` so a finished run is
   * asked for from where the last read stopped, whatever this browser's clock says.
   */
  generatedAt: string | null;
}

/** `absent`: the service has no such route (404, 405, 501). `failed`: it has one and it errored. */
export type ActivityResult =
  | { state: 'ok'; activity: Activity }
  /** `nonDurable`: the service answered, and said it keeps no durable record to report from. */
  | { state: 'absent'; nonDurable?: true }
  | { state: 'failed' };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A timestamp as epoch milliseconds; `null` for a missing, non-finite or non-positive one. */
const millis = (value: unknown): number | null => {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/** A service timestamp on this browser's clock, given how far the service's clock is ahead. */
const toLocalClock = (at: number | null, offsetMs: number): number | null =>
  at === null ? null : Math.max(1, at - offsetMs);

/** Differences below this are measurement noise (a `Date` header has one-second resolution). */
const CLOCK_NOISE_MS = 2_000;

const MAX_CLOCK_OFFSET_MS = 24 * 60 * 60 * 1_000;

/**
 * How far the service's clock is ahead of this browser's, measured on a read: its own timestamp
 * against the middle of the request. The service's dates (`started_at`, `ended_at`) are compared
 * with times this browser took (`receivedAt`, trace `at`), so a skewed clock must be removed
 * first. `0` when nothing was said or the difference is noise.
 */
export function clockOffset(
  generatedAt: string | null,
  dateHeader: string | null,
  sentAt: number,
  receivedAt: number,
): number {
  const said = generatedAt ? Date.parse(generatedAt) : dateHeader ? Date.parse(dateHeader) : NaN;
  if (!Number.isFinite(said)) return 0;
  const offset = said - (sentAt + receivedAt) / 2;
  // A date a day off is not a skewed clock but a stale or fixed one: believed, it would move
  // every run by that much.
  const size = Math.abs(offset);
  return size < CLOCK_NOISE_MS || size > MAX_CLOCK_OFFSET_MS ? 0 : Math.round(offset);
}

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

const rows = <T>(value: unknown): Partial<T>[] =>
  Array.isArray(value)
    ? (value.filter((row) => typeof row === 'object' && row !== null) as Partial<T>[])
    : [];

/**
 * Flatten a snapshot: sessions without an id and jobs without an id are dropped, what is missing
 * defaults. `null` when the body is not an object at all, so a proxy's HTML error page is not
 * mistaken for "nothing running".
 */
export function readActivity(raw: unknown, clockOffsetMs = 0): Activity | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Partial<ActivityOut>;
  // Without a list of conversations it is not a snapshot, and an empty object must not read as
  // "nothing is running".
  if (!Array.isArray(body.sessions)) return null;
  const sessions: ActivitySession[] = [];
  const jobs: ActivityJob[] = [];
  for (const row of rows<SessionActivityOut>(body.sessions)) {
    const sessionId = str(row.session_id);
    if (!sessionId) continue;
    const running = rows<ActivityJobOut>(row.jobs_running);
    sessions.push({
      sessionId,
      turnRunning: row.turn_running === true,
      jobsRunning: running.length,
      awaiting: count(row.awaiting),
      queued: rows(row.queued).length,
    });
    // Running and finished runs come as two lists; which list a run is in is what says whether it
    // is open (its `state` word is not read, so a word added later cannot reopen a finished run).
    for (const [list, open] of [
      [running, true],
      [rows<ActivityJobOut>(row.jobs_finished), false],
    ] as const) {
      for (const job of list) {
        const jobId = str(job.job_id);
        if (!jobId) continue;
        jobs.push({
          jobId,
          sessionId,
          kind: str(job.kind),
          planStep: str(job.plan_step) || null,
          startedAt: toLocalClock(millis(job.started_at), clockOffsetMs),
          running: open,
          endedAt: open ? null : toLocalClock(millis(job.ended_at), clockOffsetMs),
        });
      }
    }
  }
  return { sessions, jobs, generatedAt: str(body.generated_at) || null };
}

export const ABSENT_STATUSES: ReadonlySet<number> = new Set([404, 405, 501]);

/** How long a missing route is remembered, so a service without it is not asked every poll. */
export const ABSENT_RECHECK_MS = 5 * 60 * 1000;

let absentUntil = 0;
/** What the remembered absence was: a service that said it keeps nothing durable. */
let absentNonDurable = false;

/** Forget that the route was missing (a sign-out, a test, a deployment that just changed). */
export function resetActivityProbe(): void {
  absentUntil = 0;
  absentNonDurable = false;
}

/**
 * Ask for the snapshot. Never throws: a missing route is `absent` (and remembered for
 * `ABSENT_RECHECK_MS`), anything else that goes wrong is `failed`.
 */
export async function fetchActivity(
  auth: TokenGetter,
  options: { since?: string | null; signal?: AbortSignal; now?: number } = {},
): Promise<ActivityResult> {
  const now = options.now ?? Date.now();
  if (now < absentUntil) {
    return absentNonDurable ? { state: 'absent', nonDurable: true } : { state: 'absent' };
  }
  try {
    const token = await tokenFrom(auth);
    const sentAt = Date.now();
    const query = options.since ? `?since=${encodeURIComponent(options.since)}` : '';
    const res = await fetch(`${config.apiBase}/activity${query}`, {
      cache: 'no-store',
      ...(options.signal ? { signal: options.signal } : {}),
      headers: {
        accept: 'application/json',
        [CSRF_HEADER]: CSRF_VALUE,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (ABSENT_STATUSES.has(res.status)) {
      absentUntil = now + ABSENT_RECHECK_MS;
      absentNonDurable = false;
      return { state: 'absent' };
    }
    if (!res.ok) return { state: 'failed' };
    const body: unknown = await res.json();
    // `durable: false` is the service saying it keeps no record, so an empty list means "cannot
    // tell". Read as the contract types it, but an absent field (a body that is no snapshot at
    // all) is not that statement.
    if ((body as Partial<ActivityOut> | null)?.durable === false) {
      absentUntil = now + ABSENT_RECHECK_MS;
      absentNonDurable = true;
      return { state: 'absent', nonDurable: true };
    }
    const generatedAt = str((body as Partial<ActivityOut> | null)?.generated_at) || null;
    const activity = readActivity(
      body,
      clockOffset(generatedAt, res.headers.get('date'), sentAt, Date.now()),
    );
    if (!activity) {
      // A 200 that is not a snapshot (a proxy's page, an older shape): the route is not usable.
      absentUntil = now + ABSENT_RECHECK_MS;
      absentNonDurable = false;
      return { state: 'absent' };
    }
    absentUntil = 0;
    absentNonDurable = false;
    return { state: 'ok', activity };
  } catch {
    return { state: 'failed' };
  }
}
