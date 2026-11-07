/**
 * On taking the streams, ask the run registry how every awaited run ended; `src/state/jobTracker.ts`
 * keeps asking afterwards, on a schedule, with the same reads (`checkJob`).
 * The service's claim on a job ending is destructive, so a leader that dies between reading a frame
 * and relaying it loses it; this turns "never told" into "told late".
 *
 * `GET /jobs/{id}` maps every terminal state to
 * `completed`/`failed`/`cancelled`/`terminated`/`timed_out` (else `running` or `queued`), with a
 * failure's cause in `summary`. It does not return the push-back payload, so a reconciled card is
 * built from `result`.
 *
 * Asked about: runs this browser saw launched (`job_started`, unsettled, no ending, no feed card),
 * within the feed's retention window and at most `RECONCILE_MAX_JOBS`, newest first. Endings go
 * through `tab.publish`; the store is idempotent on `job_id`. Open runs, errors and unknown ids are
 * left alone.
 */

import { api, type TokenGetter, type DurableJobStatus } from '../api/client.ts';
import { normalizeEvent, type JobTerminalEvent } from '../../shared/events.ts';
import { ApiError } from '../api/errors.ts';
import { logger } from '../lib/logger.ts';
import { useChatStore, type ChatState } from './chatStore.ts';
import { useActivitySnapshot } from './knownJobs.ts';
import { viewedAt } from './turns.ts';
import { closedBy, feedEndings, runKey } from './runs.ts';
import type { StreamLeader } from './jobStreamLeader.ts';
import { RECONCILE_WINDOW_MS, TERMINAL_STATUSES, isTerminalJobStatus } from './jobRules.ts';

export { RECONCILE_WINDOW_MS, isTerminalJobStatus };

/** How many runs one takeover asks about, at most. Each is one `GET /jobs/{id}`. */
export const RECONCILE_MAX_JOBS = 10;

/** One run the account saw launched and has not seen end. */
export interface AwaitedJob {
  jobId: string;
  sessionId: string;
  startedAt: number;
  /** When it ended, if the snapshot dated it (`ActivityJob.endedAt`). */
  endedAt?: number | null;
}

/**
 * The runs this store saw launched and never saw end, newest first, bounded — derived from the
 * store. Each transcript is read once, in order, so a run launched again after an ending reads as
 * open; a pending question (`kind: 'awaiting'`) is not a run.
 */
export function awaitedJobs(
  state: ChatState,
  now = Date.now(),
  limit = RECONCILE_MAX_JOBS,
): AwaitedJob[] {
  const seenEnd = feedEndings(state.jobFeed);
  const found = new Map<string, AwaitedJob>();
  for (const conversation of Object.values(state.conversations)) {
    const sessionId = conversation.sessionId;
    if (!sessionId) continue;
    const open = new Map<string, AwaitedJob>();
    for (const message of conversation.messages) {
      const trace = 'trace' in message ? message.trace : undefined;
      if (!Array.isArray(trace)) continue;
      for (const entry of trace) {
        const ending =
          (entry.kind === 'job_completed' && entry.job?.jobId) ||
          (entry.kind === 'job_failed' && entry.jobFailure?.jobId) ||
          null;
        if (ending) {
          open.delete(ending);
          continue;
        }
        if (entry.kind !== 'job_started' || !entry.job?.jobId || entry.job.settled) continue;
        if (entry.job.kind === 'awaiting' || entry.at <= now - RECONCILE_WINDOW_MS) continue;
        // An ending this browser saw after the launch closes it; one before it was an earlier run.
        if (closedBy(seenEnd.get(runKey(entry.job.jobId, sessionId)), entry.at)) continue;
        open.set(entry.job.jobId, { jobId: entry.job.jobId, sessionId, startedAt: entry.at });
      }
    }
    for (const job of open.values()) found.set(runKey(job.jobId, sessionId), job);
  }
  return [...found.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
}

/**
 * The ending the stream would have delivered, built through `normalizeEvent`; `null` while the run
 * is open.
 */
export function terminalEventFrom(
  status: DurableJobStatus,
  /** The conversation the run was launched from, when the caller knows it. */
  sessionId = '',
): JobTerminalEvent | null {
  if (!TERMINAL_STATUSES.has(status.status)) return null;
  const event =
    status.status === 'completed'
      ? normalizeEvent({
          type: 'job_completed',
          job_id: status.job_id,
          session_id: sessionId,
          summary: status.result,
        })
      : normalizeEvent({
          type: 'job_failed',
          job_id: status.job_id,
          session_id: sessionId,
          // The service's own cause when it has one; otherwise the state word, because
          // `cancelled` or `timed_out` is itself the reason and "" would say nothing.
          reason: status.summary || status.status,
          // A stop the person asked for is not a failure; every other end that is not a
          // completion is one.
          outcome: status.status === 'cancelled' ? 'cancelled' : 'failed',
        });
  return event && (event.type === 'job_completed' || event.type === 'job_failed') ? event : null;
}

/**
 * Whether a run's ending is old news: it ended before the person last looked at the conversation,
 * so there is nothing in it they have not seen. The end is what ages it, not the launch: a run
 * started at 17:00 that ended at 23:00 is unread the next morning. The end is the snapshot's
 * (`ended_at`); where the service gave none, the run ended some time ago and nobody has looked
 * since, so it is news. A launch of unknown time is never what makes a run old.
 */
export function isBacklog(job: AwaitedJob): boolean {
  const snapshot = useActivitySnapshot.getState().result;
  const dated =
    job.endedAt ??
    (snapshot?.state === 'ok'
      ? snapshot.activity.jobs.find(
          (j) => j.jobId === job.jobId && j.sessionId === job.sessionId && !j.running,
        )?.endedAt
      : null);
  if (!dated) return false;
  const conversation = Object.values(useChatStore.getState().conversations).find(
    (c) => c.sessionId === job.sessionId,
  );
  return conversation !== undefined && dated <= viewedAt(conversation);
}

/** What one read of the registry found. `unknown` is any failure: the run is still open to us. */
export type JobCheck = 'ended' | 'open' | 'unknown';

/**
 * Ask the registry about one run and, if it is over, publish the ending. Never throws: an error, a
 * 404 or a state this build does not know is `unknown`, which callers treat as still open — a
 * registry that has not heard of a run yet has not said it failed. `onError` sees what went wrong
 * (the tracker backs off a rate limit).
 */
export async function checkJob(
  tab: StreamLeader,
  job: AwaitedJob,
  getToken: TokenGetter,
  getJob: (
    jobId: string,
    getToken: TokenGetter,
    sessionId?: string,
  ) => Promise<DurableJobStatus> = (jobId, token, sessionId) =>
    // Read on the tracker's and the takeover's own schedule, not at the person's request.
    api.getJob(jobId, token, sessionId, { poll: true }),
  onError?: (error: unknown) => void,
): Promise<JobCheck> {
  try {
    // The launch's own session, so a report's `exhibit_id` survives the registry's read and the
    // reconciled card still offers Open report (`api.getJob`).
    const event = terminalEventFrom(
      await getJob(job.jobId, getToken, job.sessionId),
      job.sessionId,
    );
    if (!event) return 'open';
    const held = useChatStore
      .getState()
      .jobFeed.find((item) => item.event.job_id === job.jobId && item.sessionId === job.sessionId);
    tab.publish({
      kind: 'job',
      event,
      sessionId: job.sessionId,
      backlog: isBacklog(job),
      // The run was asked about because it is open, and an ending is held for it: it began again
      // after that ending, and this one is of the new launch.
      ...(held && job.startedAt > held.receivedAt ? { relaunch: true } : {}),
    });
    return 'ended';
  } catch (error) {
    // The registry not knowing a run, or this person not being allowed to read it, is expected.
    const expected =
      error instanceof ApiError &&
      (error.kind === 'session_not_found' || error.kind === 'forbidden');
    logger[expected ? 'debug' : 'warn']('jobs.reconcile_read_failed', {
      job_id: job.jobId,
      error: error instanceof Error ? error.message : String(error),
    });
    onError?.(error);
    return 'unknown';
  }
}

/**
 * Ask about every awaited run and publish the endings. Resolves to the number published; never
 * rejects (failures are logged and skipped).
 */
export async function reconcileAfterTakeover(
  tab: StreamLeader,
  state: ChatState,
  getToken: TokenGetter,
  getJob: (
    jobId: string,
    getToken: TokenGetter,
    sessionId?: string,
  ) => Promise<DurableJobStatus> = api.getJob,
): Promise<number> {
  const awaited = awaitedJobs(state);
  if (awaited.length === 0) return 0;
  let published = 0;
  await Promise.all(
    awaited.map(async (job) => {
      if ((await checkJob(tab, job, getToken, getJob)) === 'ended') published += 1;
    }),
  );
  if (published > 0) logger.info('jobs.reconciled', { asked: awaited.length, published });
  return published;
}
