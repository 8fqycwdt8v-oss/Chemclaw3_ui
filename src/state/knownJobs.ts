/**
 * What this browser knows of the account's live work that no transcript of its own shows: the
 * durable runs `GET /activity` reports open (another tab's, another device's, a turn that ended
 * before a reload), the conversations it says have a turn running somewhere else, and which
 * conversation a waiting question belongs to.
 *
 * Kept apart from the chat store because it is not persisted and not per conversation: the next
 * snapshot replaces it wholesale. `jobTracker` polls these like any launched run, and
 * `conversationStatus` counts them for the conversation that owns the session.
 */

import { create } from 'zustand';
import type { Activity, ActivityResult } from '../api/activity.ts';
import { dictionary, runKey } from './runs.ts';

export interface KnownJobRecord {
  jobId: string;
  sessionId: string;
  startedAt: number;
}

/** What the snapshot says is happening in one conversation, beyond its runs. */
export interface RemoteSession {
  /** A turn is running on the service, whichever tab or device started it. */
  turnRunning: boolean;
  /** Questions in it waiting on this person. */
  awaiting: number;
}

/** The most waiting questions held from frames; the service's listings are the authority. */
const MAX_AWAITING_REQUESTS = 500;

/** A waiting question a frame named: its conversation, and when this browser heard. */
interface AwaitingRequest {
  sessionId: string;
  at: number;
}

interface KnownJobsState {
  /**
   * Open runs by run (`runKey`: a job id is not unique across conversations). Keyed by text from
   * the service, so the map has no prototype.
   */
  jobs: Record<string, KnownJobRecord>;
  /**
   * Conversations with a turn running or a question waiting, by session id; replaced wholesale by
   * each snapshot, so a turn that ended elsewhere stops reading as running here.
   */
  sessions: Record<string, RemoteSession>;
  /**
   * Which conversation each waiting question (`request_id`) is in, from the user stream's
   * `awaiting_answer` frames and the review queue's `GET /pending` (the authority, which replaces
   * it). A frame from a service that names no session adds nothing. Frames only bridge the gap to
   * the next snapshot, which counts the questions itself and drops what it predates.
   */
  awaitingRequests: Record<string, AwaitingRequest>;
  /**
   * Moves whenever `jobs` changes in content. A selector over the chat store that reads these runs
   * (every aggregate: sidebar, switcher, tab count) cannot see this store change, so its component
   * also subscribes to this (`useKnownJobsRevision`) and is re-evaluated by it.
   */
  revision: number;
  /**
   * Replace the set with the runs a snapshot reports as open. `readAt` is when the read began: a
   * question a frame named before it is the snapshot's to confirm or drop.
   */
  ingestActivity: (activity: Activity, now?: number, readAt?: number) => void;
  /**
   * A listing's `turn_running` flags, read only before any snapshot has: the listing is a moment
   * old by the time it is shown, and the snapshot is what keeps the flag true.
   */
  seedFromListing: (rows: readonly { session_id: string; turn_running?: boolean }[]) => void;
  /** This browser's own turn in the conversation ended: it no longer reads as running elsewhere. */
  endTurn: (sessionId: string) => void;
  /** A question opened (`waiting`) or closed in a conversation. */
  noteAwaitingRequest: (
    requestId: string,
    sessionId: string | null,
    open: boolean,
    now?: number,
  ) => void;
  /** The waiting questions the service lists for this person, replacing what was held. */
  setAwaitingRequests: (
    rows: readonly { request_id: string; session_id?: string }[],
    now?: number,
  ) => void;
  /** An ending was seen (stream, tracker): the run is no longer open. */
  forget: (jobId: string, sessionId: string) => void;
  clear: () => void;
}

const sameJobs = (
  a: Record<string, KnownJobRecord>,
  b: Record<string, KnownJobRecord>,
): boolean => {
  const ids = Object.keys(a);
  return (
    ids.length === Object.keys(b).length &&
    ids.every(
      (id) => b[id]?.sessionId === a[id]?.sessionId && b[id]?.startedAt === a[id]?.startedAt,
    )
  );
};

const sameSessions = (
  a: Record<string, RemoteSession>,
  b: Record<string, RemoteSession>,
): boolean => {
  const ids = Object.keys(a);
  return (
    ids.length === Object.keys(b).length &&
    ids.every(
      (id) => b[id]?.turnRunning === a[id]?.turnRunning && b[id]?.awaiting === a[id]?.awaiting,
    )
  );
};

const sameRequests = (
  a: Record<string, AwaitingRequest>,
  b: Record<string, AwaitingRequest>,
): boolean => {
  const ids = Object.keys(a);
  return (
    ids.length === Object.keys(b).length &&
    ids.every((id) => a[id]?.sessionId === b[id]?.sessionId && a[id]?.at === b[id]?.at)
  );
};

/** The newest `MAX_AWAITING_REQUESTS` of a set of questions. */
function newestRequests(held: Record<string, AwaitingRequest>): Record<string, AwaitingRequest> {
  const ids = Object.keys(held);
  if (ids.length <= MAX_AWAITING_REQUESTS) return held;
  const kept = dictionary<AwaitingRequest>();
  ids
    .sort((x, y) => (held[y]?.at ?? 0) - (held[x]?.at ?? 0))
    .slice(0, MAX_AWAITING_REQUESTS)
    .forEach((id) => (kept[id] = held[id] as AwaitingRequest));
  return kept;
}

/**
 * When this browser's own turn in a session last ended. A snapshot whose read began before that
 * still shows the turn running; it is stale on that point and must not bring it back.
 */
const turnEndedAt = new Map<string, number>();
const MAX_ENDED_TURNS = 200;

/**
 * Runs the last snapshots stopped listing as open, kept for `GONE_GRACE_MS`. A run that finished
 * between one snapshot and the next frame about it is otherwise unknown to both the takeover
 * reconcile and the tracker, and its ending is never asked for.
 */
export const GONE_GRACE_MS = 2 * 60_000;
const MAX_GONE = 200;
const goneRuns = new Map<string, { record: KnownJobRecord; at: number }>();

/** Runs a snapshot dropped within the grace period and no ending has been seen for. */
export function recentlyGoneJobs(now = Date.now()): KnownJobRecord[] {
  for (const [key, held] of goneRuns) if (now - held.at >= GONE_GRACE_MS) goneRuns.delete(key);
  return [...goneRuns.values()].map((held) => held.record);
}

export const useKnownJobs = create<KnownJobsState>()((set) => ({
  jobs: dictionary<KnownJobRecord>(),
  sessions: dictionary<RemoteSession>(),
  awaitingRequests: dictionary<AwaitingRequest>(),
  revision: 0,
  seedFromListing(rows) {
    if (useActivitySnapshot.getState().result !== null) return;
    set((s) => {
      const next = Object.assign(dictionary<RemoteSession>(), s.sessions);
      for (const row of rows) {
        if (row.turn_running === true && !next[row.session_id]) {
          next[row.session_id] = { turnRunning: true, awaiting: 0 };
        }
      }
      return sameSessions(s.sessions, next) ? {} : { sessions: next, revision: s.revision + 1 };
    });
  },
  endTurn(sessionId) {
    turnEndedAt.delete(sessionId);
    turnEndedAt.set(sessionId, Date.now());
    if (turnEndedAt.size > MAX_ENDED_TURNS)
      turnEndedAt.delete([...turnEndedAt.keys()][0] as string);
    set((s) => {
      const held = s.sessions[sessionId];
      if (!held?.turnRunning) return {};
      const sessions = Object.assign(dictionary<RemoteSession>(), s.sessions);
      if (held.awaiting > 0) sessions[sessionId] = { ...held, turnRunning: false };
      else delete sessions[sessionId];
      return { sessions, revision: s.revision + 1 };
    });
  },
  noteAwaitingRequest(requestId, sessionId, open, now = Date.now()) {
    set((s) => {
      const next = Object.assign(dictionary<AwaitingRequest>(), s.awaitingRequests);
      if (open && sessionId) next[requestId] = { sessionId, at: now };
      else delete next[requestId];
      const bounded = newestRequests(next);
      return sameRequests(s.awaitingRequests, bounded)
        ? {}
        : { awaitingRequests: bounded, revision: s.revision + 1 };
    });
  },
  setAwaitingRequests(rows, now = Date.now()) {
    set((s) => {
      const next = dictionary<AwaitingRequest>();
      for (const row of rows) {
        if (row.session_id) {
          // Heard already: the time it was first heard stands.
          next[row.request_id] = {
            sessionId: row.session_id,
            at: s.awaitingRequests[row.request_id]?.at ?? now,
          };
        }
      }
      const bounded = newestRequests(next);
      return sameRequests(s.awaitingRequests, bounded)
        ? {}
        : { awaitingRequests: bounded, revision: s.revision + 1 };
    });
  },
  ingestActivity(activity, now = Date.now(), readAt = now) {
    set((s) => {
      const next = dictionary<KnownJobRecord>();
      for (const job of activity.jobs) {
        // A question waiting on the person is listed with the runs, but it is not a calculation.
        if (!job.running || job.kind === 'awaiting') continue;
        const key = runKey(job.jobId, job.sessionId);
        next[key] = {
          jobId: job.jobId,
          sessionId: job.sessionId,
          // A start the service did not report is when this browser first saw the run open, kept
          // across snapshots so its age keeps counting.
          startedAt: job.startedAt ?? s.jobs[key]?.startedAt ?? now,
        };
      }
      for (const key of Object.keys(next)) goneRuns.delete(key);
      for (const key of Object.keys(s.jobs)) {
        if (Object.hasOwn(next, key)) continue;
        goneRuns.delete(key);
        goneRuns.set(key, { record: s.jobs[key] as KnownJobRecord, at: now });
        if (goneRuns.size > MAX_GONE) goneRuns.delete(goneRuns.keys().next().value as string);
      }
      const sessions = dictionary<RemoteSession>();
      for (const row of activity.sessions) {
        // A read that began before this browser's own turn ended there still shows it running.
        const stale = row.turnRunning && (turnEndedAt.get(row.sessionId) ?? 0) >= readAt;
        const turnRunning = row.turnRunning && !stale;
        if (turnRunning || row.awaiting > 0) {
          sessions[row.sessionId] = { turnRunning, awaiting: row.awaiting };
        }
      }
      // The snapshot counts the questions waiting on this person itself: a question a frame named
      // before this read began is confirmed or gone, and no longer read from the frame. One named
      // since is the frame's until the next snapshot.
      const requests = dictionary<AwaitingRequest>();
      for (const id of Object.keys(s.awaitingRequests)) {
        const held = s.awaitingRequests[id] as AwaitingRequest;
        if (held.at >= readAt) requests[id] = held;
      }
      return sameJobs(s.jobs, next) &&
        sameSessions(s.sessions, sessions) &&
        sameRequests(s.awaitingRequests, requests)
        ? {}
        : { jobs: next, sessions, awaitingRequests: requests, revision: s.revision + 1 };
    });
  },
  forget(jobId, sessionId) {
    set((s) => {
      const key = runKey(jobId, sessionId);
      goneRuns.delete(key);
      if (!Object.hasOwn(s.jobs, key)) return {};
      const jobs = Object.assign(dictionary<KnownJobRecord>(), s.jobs);
      delete jobs[key];
      return { jobs, revision: s.revision + 1 };
    });
  },
  clear() {
    goneRuns.clear();
    set((s) =>
      Object.keys(s.jobs).length +
        Object.keys(s.sessions).length +
        Object.keys(s.awaitingRequests).length ===
      0
        ? {}
        : {
            jobs: dictionary<KnownJobRecord>(),
            sessions: dictionary<RemoteSession>(),
            awaitingRequests: dictionary<AwaitingRequest>(),
            revision: s.revision + 1,
          },
    );
  },
}));

/**
 * Subscribe a component whose chat-store selector reads the known runs, so it is re-evaluated when
 * they change. Returns a primitive: nothing renders per token.
 */
export const useKnownJobsRevision = (): number => useKnownJobs((s) => s.revision);

interface SnapshotState {
  /** The newest answer; `null` before the first. */
  result: ActivityResult | null;
  /** When it came (epoch ms). */
  at: number;
}

/** The last account-wide snapshot, for the activity board. Not persisted. */
export const useActivitySnapshot = create<SnapshotState>()(() => ({ result: null, at: 0 }));

/** Forget everything read from the account's live activity (a sign-out, a reset). */
export function forgetLiveActivity(): void {
  turnEndedAt.clear();
  useKnownJobs.getState().clear();
  useActivitySnapshot.setState({ result: null, at: 0 });
}

/** What the snapshot and the user stream say of one conversation beyond its runs. */
export function remoteStateOf(
  state: Pick<KnownJobsState, 'sessions' | 'awaitingRequests'>,
  sessionId: string | null,
): { turnRunning: boolean; awaiting: number } {
  if (!sessionId) return { turnRunning: false, awaiting: 0 };
  const held = Object.values(state.awaitingRequests).filter(
    (request) => request.sessionId === sessionId,
  ).length;
  const snap = Object.hasOwn(state.sessions, sessionId) ? state.sessions[sessionId] : undefined;
  return {
    turnRunning: snap?.turnRunning === true,
    // The snapshot counts what the person can answer; the map holds what frames said since the
    // last one. Whichever is larger, never their sum: one question is in both.
    awaiting: Math.max(held, snap?.awaiting ?? 0),
  };
}

/** The known open runs of one session. */
export function knownJobsOf(
  jobs: Record<string, KnownJobRecord>,
  sessionId: string | null,
): KnownJobRecord[] {
  if (!sessionId) return [];
  return Object.values(jobs).filter((job) => job.sessionId === sessionId);
}
