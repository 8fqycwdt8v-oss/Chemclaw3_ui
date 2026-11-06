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

interface KnownJobsState {
  /** Open runs by job id. */
  jobs: Record<string, KnownJobRecord>;
  /**
   * Conversations with a turn running or a question waiting, by session id; replaced wholesale by
   * each snapshot, so a turn that ended elsewhere stops reading as running here.
   */
  sessions: Record<string, RemoteSession>;
  /**
   * Which conversation each waiting question (`request_id`) is in, from the user stream's
   * `awaiting_answer` frames and the review queue's `GET /pending` (the authority, which replaces
   * it). A frame from a service that names no session adds nothing.
   */
  awaitingRequests: Record<string, string>;
  /**
   * Moves whenever `jobs` changes in content. A selector over the chat store that reads these runs
   * (every aggregate: sidebar, switcher, tab count) cannot see this store change, so its component
   * also subscribes to this (`useKnownJobsRevision`) and is re-evaluated by it.
   */
  revision: number;
  /** Replace the set with the runs a snapshot reports as open. */
  ingestActivity: (activity: Activity, now?: number) => void;
  /**
   * A listing's `turn_running` flags, read only before any snapshot has: the listing is a moment
   * old by the time it is shown, and the snapshot is what keeps the flag true.
   */
  seedFromListing: (rows: readonly { session_id: string; turn_running?: boolean }[]) => void;
  /** This browser's own turn in the conversation ended: it no longer reads as running elsewhere. */
  endTurn: (sessionId: string) => void;
  /** A question opened (`waiting`) or closed in a conversation. */
  noteAwaitingRequest: (requestId: string, sessionId: string | null, open: boolean) => void;
  /** The waiting questions the service lists for this person, replacing what was held. */
  setAwaitingRequests: (rows: readonly { request_id: string; session_id?: string }[]) => void;
  /** An ending was seen (stream, tracker): the run is no longer open. */
  forget: (jobId: string) => void;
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

const sameMap = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
};

export const useKnownJobs = create<KnownJobsState>()((set) => ({
  jobs: {},
  sessions: {},
  awaitingRequests: {},
  revision: 0,
  seedFromListing(rows) {
    if (useActivitySnapshot.getState().result !== null) return;
    set((s) => {
      const next = { ...s.sessions };
      for (const row of rows) {
        if (row.turn_running === true && !next[row.session_id]) {
          next[row.session_id] = { turnRunning: true, awaiting: 0 };
        }
      }
      return sameSessions(s.sessions, next) ? {} : { sessions: next, revision: s.revision + 1 };
    });
  },
  endTurn(sessionId) {
    set((s) => {
      const held = s.sessions[sessionId];
      if (!held?.turnRunning) return {};
      const { [sessionId]: _gone, ...rest } = s.sessions;
      const sessions =
        held.awaiting > 0 ? { ...rest, [sessionId]: { ...held, turnRunning: false } } : rest;
      return { sessions, revision: s.revision + 1 };
    });
  },
  noteAwaitingRequest(requestId, sessionId, open) {
    set((s) => {
      const next = { ...s.awaitingRequests };
      if (open && sessionId) next[requestId] = sessionId;
      else delete next[requestId];
      return sameMap(s.awaitingRequests, next)
        ? {}
        : { awaitingRequests: next, revision: s.revision + 1 };
    });
  },
  setAwaitingRequests(rows) {
    set((s) => {
      const next: Record<string, string> = {};
      for (const row of rows) if (row.session_id) next[row.request_id] = row.session_id;
      return sameMap(s.awaitingRequests, next)
        ? {}
        : { awaitingRequests: next, revision: s.revision + 1 };
    });
  },
  ingestActivity(activity, now = Date.now()) {
    set((s) => {
      const next: Record<string, KnownJobRecord> = {};
      for (const job of activity.jobs) {
        if (!job.running) continue;
        next[job.jobId] = {
          jobId: job.jobId,
          sessionId: job.sessionId,
          // A start the service did not report is when this browser first saw the run open, kept
          // across snapshots so its age keeps counting.
          startedAt: job.startedAt ?? s.jobs[job.jobId]?.startedAt ?? now,
        };
      }
      const sessions: Record<string, RemoteSession> = {};
      for (const row of activity.sessions) {
        if (row.turnRunning || row.awaiting > 0) {
          sessions[row.sessionId] = { turnRunning: row.turnRunning, awaiting: row.awaiting };
        }
      }
      return sameJobs(s.jobs, next) && sameSessions(s.sessions, sessions)
        ? {}
        : { jobs: next, sessions, revision: s.revision + 1 };
    });
  },
  forget(jobId) {
    set((s) => {
      if (!(jobId in s.jobs)) return {};
      const { [jobId]: _gone, ...rest } = s.jobs;
      return { jobs: rest, revision: s.revision + 1 };
    });
  },
  clear() {
    set((s) =>
      Object.keys(s.jobs).length +
        Object.keys(s.sessions).length +
        Object.keys(s.awaitingRequests).length ===
      0
        ? {}
        : { jobs: {}, sessions: {}, awaitingRequests: {}, revision: s.revision + 1 },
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
  useKnownJobs.getState().clear();
  useActivitySnapshot.setState({ result: null, at: 0 });
}

/** What the snapshot and the user stream say of one conversation beyond its runs. */
export function remoteStateOf(
  state: Pick<KnownJobsState, 'sessions' | 'awaitingRequests'>,
  sessionId: string | null,
): { turnRunning: boolean; awaiting: number } {
  if (!sessionId) return { turnRunning: false, awaiting: 0 };
  const held = Object.values(state.awaitingRequests).filter((id) => id === sessionId).length;
  const snap = state.sessions[sessionId];
  return {
    turnRunning: snap?.turnRunning === true,
    // The snapshot counts what the person can answer; the map names what a frame said. Whichever
    // is larger, never their sum: one question is in both.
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
