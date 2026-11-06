/**
 * Durable runs this browser knows are open that no transcript of its own shows: the ones
 * `GET /activity` reports (another tab's, another device's, a turn that ended before a reload).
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

interface KnownJobsState {
  /** Open runs by job id. */
  jobs: Record<string, KnownJobRecord>;
  /**
   * Moves whenever `jobs` changes in content. A selector over the chat store that reads these runs
   * (every aggregate: sidebar, switcher, tab count) cannot see this store change, so its component
   * also subscribes to this (`useKnownJobsRevision`) and is re-evaluated by it.
   */
  revision: number;
  /** Replace the set with the runs a snapshot reports as open. */
  ingestActivity: (activity: Activity, now?: number) => void;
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

export const useKnownJobs = create<KnownJobsState>()((set) => ({
  jobs: {},
  revision: 0,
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
      return sameJobs(s.jobs, next) ? {} : { jobs: next, revision: s.revision + 1 };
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
    set((s) => (Object.keys(s.jobs).length === 0 ? {} : { jobs: {}, revision: s.revision + 1 }));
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

/** The known open runs of one session. */
export function knownJobsOf(
  jobs: Record<string, KnownJobRecord>,
  sessionId: string | null,
): KnownJobRecord[] {
  if (!sessionId) return [];
  return Object.values(jobs).filter((job) => job.sessionId === sessionId);
}
