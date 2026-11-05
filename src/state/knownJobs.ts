/**
 * Durable runs this browser knows are open that no transcript of its own shows: the ones
 * `GET /activity` reports (another tab's, another device's, a turn that ended before a reload).
 *
 * Kept apart from the chat store because it is not persisted and not per conversation: the next
 * snapshot replaces it wholesale. `jobTracker` polls these like any launched run, and
 * `conversationStatus` counts them for the conversation that owns the session.
 */

import { create } from 'zustand';
import type { Activity } from '../api/activity.ts';

export interface KnownJobRecord {
  jobId: string;
  sessionId: string;
  startedAt: number;
}

interface KnownJobsState {
  /** Open runs by job id. */
  jobs: Record<string, KnownJobRecord>;
  /** Replace the set with the runs a snapshot reports as open. */
  ingestActivity: (activity: Activity) => void;
  /** An ending was seen (stream, tracker): the run is no longer open. */
  forget: (jobId: string) => void;
  clear: () => void;
}

export const useKnownJobs = create<KnownJobsState>()((set) => ({
  jobs: {},
  ingestActivity(activity) {
    const next: Record<string, KnownJobRecord> = {};
    for (const job of activity.jobs) {
      if (!job.running) continue;
      next[job.jobId] = { jobId: job.jobId, sessionId: job.sessionId, startedAt: job.startedAt };
    }
    set({ jobs: next });
  },
  forget(jobId) {
    set((s) => {
      if (!(jobId in s.jobs)) return {};
      const { [jobId]: _gone, ...rest } = s.jobs;
      return { jobs: rest };
    });
  },
  clear() {
    set({ jobs: {} });
  },
}));

/** The known open runs of one session. */
export function knownJobsOf(
  jobs: Record<string, KnownJobRecord>,
  sessionId: string | null,
): KnownJobRecord[] {
  if (!sessionId) return [];
  return Object.values(jobs).filter((job) => job.sessionId === sessionId);
}
