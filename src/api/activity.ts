/**
 * The account-wide activity snapshot (`GET /activity`), read defensively.
 *
 * The service may not have the route yet, or may have it in a shape this build predates. Neither
 * is an error: callers get `absent` and derive status from what this browser already knows
 * (`conversationStatus`, `jobTracker`). The shapes below are declared here, not generated, because
 * the route is not in the pinned contract; they hold only what the status layer reads, and move to
 * `shared/wire.ts` when the contract is bumped. Its route is listed in `PROVISIONAL_ROUTES`
 * (`tests/clientRequests.ts`), which the step that bumps the contract deletes it from.
 */

import { config } from '../env.ts';
import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';
import { tokenFrom, type TokenGetter } from './client.ts';

/** One session's live state, as the snapshot reports it. */
export interface ActivitySession {
  sessionId: string;
  /** A turn is running or detached on the service, whichever tab started it. */
  turnRunning: boolean;
  /** Durable runs still open for this session. */
  jobsRunning: number;
  /** The server-side project, when the service files conversations (absent today). */
  projectId: string | null;
}

/** One durable run in the snapshot. */
export interface ActivityJob {
  jobId: string;
  sessionId: string;
  kind: string;
  planStep: string | null;
  /** Epoch milliseconds the run started, or `null` when the service did not say (or said nonsense). */
  startedAt: number | null;
  /** Whether the run is still open; a finished run is reported once, then drops out. */
  running: boolean;
}

export interface Activity {
  sessions: ActivitySession[];
  jobs: ActivityJob[];
}

/** `absent`: the service has no such route (404, 405, 501). `failed`: it has one and it errored. */
export type ActivityResult =
  { state: 'ok'; activity: Activity } | { state: 'absent' } | { state: 'failed' };

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** A timestamp as epoch milliseconds; `null` for a missing, non-finite or non-positive one. */
const millis = (value: unknown): number | null => {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const asRecords = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value)
    ? value.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null)
    : [];

/**
 * Read a snapshot, dropping rows that lack an id and defaulting what is missing. `null` when the
 * body is not an object at all, so a proxy's HTML error page is not mistaken for "nothing running".
 */
export function readActivity(raw: unknown): Activity | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const sessions = asRecords(body.sessions)
    .filter((row) => str(row.session_id))
    .map((row): ActivitySession => ({
      sessionId: str(row.session_id),
      turnRunning: row.turn_running === true,
      jobsRunning:
        typeof row.jobs_running === 'number' && row.jobs_running > 0
          ? Math.floor(row.jobs_running)
          : 0,
      projectId: str(row.project_id) || null,
    }));
  const jobs = asRecords(body.jobs)
    .filter((row) => str(row.job_id) && str(row.session_id))
    .map((row): ActivityJob => ({
      jobId: str(row.job_id),
      sessionId: str(row.session_id),
      kind: str(row.kind),
      planStep: str(row.plan_step) || null,
      startedAt: millis(row.started_at),
      // Anything but an explicit terminal word is open: the safe error is polling a finished
      // run once more, not hiding a live one.
      running: !['completed', 'failed', 'cancelled', 'terminated', 'timed_out'].includes(
        str(row.state || row.status),
      ),
    }));
  return { sessions, jobs };
}

export const ABSENT_STATUSES: ReadonlySet<number> = new Set([404, 405, 501]);

/** How long a missing route is remembered, so a service without it is not asked every poll. */
export const ABSENT_RECHECK_MS = 5 * 60 * 1000;

let absentUntil = 0;

/** Forget that the route was missing (a sign-out, a test, a deployment that just changed). */
export function resetActivityProbe(): void {
  absentUntil = 0;
}

/**
 * Ask for the snapshot. Never throws: a missing route is `absent` (and remembered for
 * `ABSENT_RECHECK_MS`), anything else that goes wrong is `failed`.
 */
export async function fetchActivity(
  auth: TokenGetter,
  options: { since?: number; signal?: AbortSignal; now?: number } = {},
): Promise<ActivityResult> {
  const now = options.now ?? Date.now();
  if (now < absentUntil) return { state: 'absent' };
  try {
    const token = await tokenFrom(auth);
    const query = options.since ? `?since=${encodeURIComponent(String(options.since))}` : '';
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
      return { state: 'absent' };
    }
    if (!res.ok) return { state: 'failed' };
    const activity = readActivity(await res.json());
    if (!activity) {
      // A 200 that is not a snapshot (a proxy's page, an older shape): the route is not usable.
      absentUntil = now + ABSENT_RECHECK_MS;
      return { state: 'absent' };
    }
    absentUntil = 0;
    return { state: 'ok', activity };
  } catch {
    return { state: 'failed' };
  }
}
