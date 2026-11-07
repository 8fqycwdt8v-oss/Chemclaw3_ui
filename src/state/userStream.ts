/**
 * The ONE per-user event stream (`GET /events`), held by the leader tab in place of the
 * per-conversation streams (`useJobStreams`).
 *
 * It reads by cursor and claims nothing, so the model's own pickup of a job's result is untouched
 * and a frame lost to a dead tab is read again on resume. Frames are at-least-once and are a
 * notification: the state to render is `GET /activity`, which this re-reads whenever the stream may
 * have missed something (a connection that could not resume, or a `stream_ready` naming a position
 * other than the one asked for).
 *
 * A service without the route (404, 405, 501) answers `absent` once, remembered for the page's
 * life, and the caller falls back to the per-conversation streams.
 */

import { CSRF_HEADER, CSRF_VALUE } from '../../shared/auth.ts';
import {
  sessionIdOf,
  type AwaitingAnswerEvent,
  type ChemclawEvent,
  type ExhibitEvent,
  type JobTerminalEvent,
} from '../../shared/events.ts';
import { config } from '../env.ts';
import { retryAfterSeconds } from '../api/errors.ts';
import type { AuthProvider } from '../auth/types.ts';
import { MAX_BACKOFF_MS, backoff, sleep } from '../lib/backoff.ts';
import { logger } from '../lib/logger.ts';
import { readEventStream } from '../lib/sse.ts';
import { resetWithHistory } from './chatStore.ts';
import { ABSENT_STATUSES } from '../api/activity.ts';

/**
 * Consecutive connects that delivered nothing before the stream is reported as failing (about 30 s
 * of backoff), so a rollout blip does not raise the indicator but a real outage does.
 */
export const USER_STREAM_FAILURES_BEFORE_REPORTING = 4;

/** The label the stream's health carries in `jobStreamsFailing`, where a session id would be. */
export const USER_STREAM_KEY = '*';

/** How many frame keys are remembered; the service re-sends a short lookback, never more. */
const DEDUPE_CAPACITY = 500;

/**
 * How long a connection must stay open after `stream_ready` before it counts as working. A service
 * that opens the stream, says ready and then ends it with an `error` frame is not delivering, and
 * must meet a growing backoff rather than an immediate retry.
 */
export const USER_STREAM_HEALTHY_MS = 5_000;

/**
 * A frame's SSE id is `<event id>-<seq>`: the row's own id, and the launch count of its run (a run
 * the service re-executes under the same job id reopens with a new seq). The string as a whole is
 * not stable across replays (a resume re-sends rows under the cursor of the moment), so each half
 * is used for what it identifies. `null` for an id of another shape or none.
 */
export function parseFrameId(
  id: string | null | undefined,
): { eventId: string; seq: string } | null {
  const match = /^([0-9]{1,18})-([0-9]{1,18})$/.exec(id ?? '');
  return match ? { eventId: match[1] as string, seq: match[2] as string } : null;
}

/**
 * What identifies a frame the service may send twice. A job frame is one run's start or ending:
 * job, conversation and seq, so a run re-executed under the same job id is not the earlier run's
 * frame again. A question or an artefact is one row: its event id, so a question the service asks
 * again under the same request id (a deterministic hash) after it expired or was answered is a new
 * frame. A service that sends no usable id gets the coarser key it always had. `null` for a frame
 * that is not deduplicated.
 */
export function frameKey(event: ChemclawEvent, frameId?: string | null): string | null {
  const id = parseFrameId(frameId);
  switch (event.type) {
    case 'job_started':
    case 'job_completed':
    case 'job_failed':
      return `${event.type}:${event.job_id}:${event.session_id ?? ''}${id ? `:${id.seq}` : ''}`;
    case 'awaiting_answer':
      return id ? `awaiting:${id.eventId}` : `awaiting:${event.request_id}:${event.state}`;
    case 'exhibit':
      // The op is part of the key: a delete names the head revision it removed, the same one the
      // write it follows carried.
      return id
        ? `exhibit:${id.eventId}`
        : `exhibit:${event.exhibit_id}:${event.revision}:${event.op}`;
    default:
      return null;
  }
}

/**
 * A bounded memory of frame keys. A key is remembered only once its frame was handled
 * (`remember`), so a frame whose handler failed is not also taken for done; `fresh` asks and
 * remembers in one step.
 */
export function createDeduper(capacity = DEDUPE_CAPACITY): {
  seen: (key: string) => boolean;
  remember: (key: string) => void;
  fresh: (key: string) => boolean;
} {
  const held = new Set<string>();
  const remember = (key: string): void => {
    held.delete(key);
    held.add(key);
    if (held.size > capacity) {
      const oldest = held.values().next().value;
      if (oldest !== undefined) held.delete(oldest);
    }
  };
  return {
    seen: (key) => held.has(key),
    remember,
    fresh(key) {
      if (held.has(key)) return false;
      remember(key);
      return true;
    },
  };
}

/** What the stream hands the rest of the app, so it does not depend on the election's types. */
export interface UserStreamSink {
  /** A run ended; `seq` is its launch count when the frame's id carried one. */
  job(event: JobTerminalEvent, sessionId: string, seq: string | null): void;
  /** A run began (again): any ending this browser holds for that run is of an earlier launch. */
  started(jobId: string, sessionId: string, seq: string | null): void;
  awaiting(event: AwaitingAnswerEvent): void;
  exhibit(sessionId: string, event: ExhibitEvent): void;
  /** Something started or changed that the snapshot should be asked about. */
  refresh(): void;
  /** The stream is failing (or has recovered); drives the indicator. */
  health(failing: boolean): void;
  /** This tab was told it is over its share of streams (two cap refusals in a row). */
  throttled(): void;
}

/** What a stream's life left behind, kept across its reconnects within one leader term. */
export interface UserStreamMemory {
  /** The SSE id of the last frame read: where a reconnect resumes. */
  lastId: string | null;
  deduper: ReturnType<typeof createDeduper>;
  /** Frames whose handler threw and that were dropped, so a poison frame is neither looped on nor silent. */
  dropped: number;
}

export const newUserStreamMemory = (): UserStreamMemory => ({
  lastId: null,
  deduper: createDeduper(),
  dropped: 0,
});

let absent = false;

/**
 * The failing indicator as a latch: it closes after `threshold` consecutive failed connects and
 * opens again only when the stream delivers, so a blip never raises it and a recovery always
 * clears it. Each change is reported once.
 */
export function createHealthLatch(
  threshold: number,
  report: (failing: boolean) => void,
): { failed(): number; delivered(): void } {
  let failures = 0;
  let reporting = false;
  return {
    failed() {
      failures += 1;
      if (failures >= threshold && !reporting) {
        reporting = true;
        report(true);
      }
      return failures;
    },
    delivered() {
      failures = 0;
      if (reporting) {
        reporting = false;
        report(false);
      }
    },
  };
}

/** Whether the service was found to have no user stream. */
export const userStreamAbsent = (): boolean => absent;

/** Forget that the route was missing (a sign-out, a test). */
export function resetUserStreamProbe(): void {
  absent = false;
}
resetWithHistory(resetUserStreamProbe);

/** What a 404 on the route does, for a test of the per-conversation fallback. */
export function markUserStreamAbsent(): void {
  absent = true;
}

/**
 * Hold the stream until aborted. Resolves `'absent'` when the service has no such route, `'ended'`
 * on abort or an unrecoverable sign-in. Reconnects with backoff, resuming from `memory.lastId`.
 */
export async function runUserStream(
  auth: AuthProvider,
  signal: AbortSignal,
  memory: UserStreamMemory,
  sink: UserStreamSink,
): Promise<'absent' | 'ended'> {
  let attempt = 0;
  let consecutive429 = 0;
  let reauthed = false;
  const latch = createHealthLatch(USER_STREAM_FAILURES_BEFORE_REPORTING, (failing) =>
    sink.health(failing),
  );
  /** Failed connects since the stream last delivered, for the backoff choice below. */
  let failures = 0;

  const failed = (reason: string, status?: number): void => {
    failures = latch.failed();
    logger.warn('userstream.connect_failed', {
      reason,
      ...(status ? { status } : {}),
      attempt: failures,
    });
  };
  const delivering = (): void => {
    reauthed = false;
    failures = 0;
    latch.delivered();
  };

  while (!signal.aborted) {
    try {
      const token = await auth.getAccessToken();
      const sent = memory.lastId;
      const res = await fetch(`${config.apiBase}/events`, {
        signal,
        cache: 'no-store',
        headers: {
          accept: 'text/event-stream',
          [CSRF_HEADER]: CSRF_VALUE,
          // A fetch stream does not resend this itself, as a native EventSource would.
          ...(sent ? { 'last-event-id': sent } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      });

      if (ABSENT_STATUSES.has(res.status)) {
        absent = true;
        await res.body?.cancel().catch(() => undefined);
        return 'absent';
      }

      if (res.status === 429) {
        // As the per-conversation streams read it: a `Retry-After` is the limiter (honoured,
        // counted as a failed connect); none, or the cap's own header, is the stream cap, held
        // elsewhere.
        const header = res.headers.get('retry-after');
        const cap = isStreamCap(res.headers);
        attempt += 1;
        if (header?.trim() && !cap) {
          const wait = retryAfterSeconds(header);
          failed('rate_limited', 429);
          if (failures >= USER_STREAM_FAILURES_BEFORE_REPORTING || wait === null) {
            await backoff(attempt, signal);
          } else {
            await sleep(Math.min(wait * 1_000, MAX_BACKOFF_MS), signal);
          }
          continue;
        }
        consecutive429 += 1;
        if (consecutive429 >= 2) sink.throttled();
        failed('stream_cap', 429);
        await backoff(Math.max(attempt, 6), signal);
        continue;
      }
      consecutive429 = 0;

      if (res.status === 401) {
        let recovered = false;
        if (!reauthed) {
          try {
            recovered = await auth.handleUnauthorized();
          } catch {
            recovered = false;
          }
        }
        if (signal.aborted) return 'ended';
        if (reauthed || !recovered) {
          logger.warn('userstream.unauthorized', {});
          sink.health(true);
          return 'ended';
        }
        reauthed = true;
        continue;
      }

      if (res.status === 422 && sent) {
        // A cursor the service does not recognise (a different deployment): start from now and
        // read the snapshot, rather than asking for it forever.
        memory.lastId = null;
        continue;
      }

      if (!res.ok || !res.body) {
        attempt += 1;
        failed('status', res.status);
        await backoff(attempt, signal);
        continue;
      }

      let working = false;
      let errored = false;
      // `stream_ready` only says the service accepted the connection. It counts as working once the
      // connection has stayed up for a while (or once a real frame arrives), not before.
      let readyTimer: ReturnType<typeof setTimeout> | undefined;
      const proven = (): void => {
        working = true;
        attempt = 0;
        delivering();
      };
      try {
        for await (const frame of readEventStream(res.body)) {
          const event = frame.event;
          const type = event?.type;
          if (type === 'stream_ready') {
            readyTimer ??= setTimeout(proven, USER_STREAM_HEALTHY_MS);
          } else if (type === 'error') {
            // The service is ending the stream (`storage_unavailable`): not evidence of health, and
            // the next connect waits longer than the last.
            errored = true;
            clearTimeout(readyTimer);
            readyTimer = undefined;
          } else if (!working) {
            // Any other frame, usable or not, is the service itself producing.
            proven();
          }
          if (event) {
            try {
              handle(event, sent, frame.id, memory, sink);
            } catch (error) {
              // One bad frame is not worth dropping the stream, nor reading it again on resume (it
              // would fail again): counted and logged, and the cursor moves past it.
              memory.dropped += 1;
              logger.warn('userstream.frame_dropped', {
                type: event.type,
                dropped: memory.dropped,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          if (errored && type === 'error') failed('stream_error');
          // Only a cursor of the shape the service issues is ever sent back as `last-event-id`.
          if (parseFrameId(frame.id)) memory.lastId = frame.id;
        }
      } finally {
        clearTimeout(readyTimer);
      }

      if (signal.aborted) return 'ended';
      attempt += 1;
      if (!working && !errored) failed('closed');
      await backoff(attempt, signal);
    } catch {
      if (signal.aborted) return 'ended';
      attempt += 1;
      failed('transport');
      await backoff(attempt, signal);
    }
  }
  return 'ended';
}

/** Whether a 429 is the per-user stream cap rather than the request limiter. */
export function isStreamCap(headers: Headers): boolean {
  return headers.get('x-chemclaw-stream-cap') === '1' || !headers.get('retry-after')?.trim();
}

/** Route one frame. `sent` is the cursor this connection was opened with. */
function handle(
  event: ChemclawEvent,
  sent: string | null,
  frameId: string,
  memory: UserStreamMemory,
  sink: UserStreamSink,
): void {
  if (event.type === 'stream_ready') {
    // The position the service actually reads from. Anything but the one asked for (none asked, or
    // a cursor it moved into range) means frames may have been missed: the snapshot is the truth.
    if (event.cursor !== sent) sink.refresh();
    memory.lastId = parseFrameId(event.cursor) ? event.cursor : null;
    return;
  }
  const key = frameKey(event, frameId);
  if (key !== null && memory.deduper.seen(key)) return;
  route(event, frameId, sink);
  // Only once it was handled: a frame whose handler threw is not also taken for done.
  if (key !== null) memory.deduper.remember(key);
}

function route(event: ChemclawEvent, frameId: string, sink: UserStreamSink): void {
  const seq = parseFrameId(frameId)?.seq ?? null;
  switch (event.type) {
    case 'job_completed':
    case 'job_failed': {
      const sessionId = sessionIdOf(event);
      // A service that predates `session_id` on the frame: the snapshot knows where it belongs.
      if (sessionId) sink.job(event, sessionId, seq);
      else sink.refresh();
      return;
    }
    case 'job_started': {
      // A run begun in another tab or on another device: the snapshot has its kind and step.
      const sessionId = sessionIdOf(event);
      if (sessionId) sink.started(event.job_id, sessionId, seq);
      sink.refresh();
      return;
    }
    case 'awaiting_answer':
      sink.awaiting(event);
      return;
    case 'exhibit': {
      const sessionId = sessionIdOf(event);
      if (sessionId) sink.exhibit(sessionId, event);
      return;
    }
    default:
      return;
  }
}
