/**
 * Two facts about runs that the status layer and the leader's reconcile both read, kept apart from
 * the reconcile so the status layer does not pull the leader's code into the first load.
 */

/**
 * How old a launch may be and still be asked about: the job feed's seven-day retention
 * (`JOB_FEED_MAX_AGE_MS`).
 */
export const RECONCILE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The words `GET /jobs/{id}` ends a run with (`_TERMINAL` upstream). Listed explicitly, so any
 * other word (e.g. `queued`) is treated as open.
 */
export const TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'cancelled',
  'terminated',
  'timed_out',
]);

/** Whether the registry says the run is over; shared with `JobsPanel`. */
export function isTerminalJobStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}
