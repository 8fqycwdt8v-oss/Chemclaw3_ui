/**
 * Plans this browser has seen decided, by plan hash, so a row that still carries the plan's
 * approval request in its transcript stops calling it "waiting for your decision" once the
 * decision is recorded, wherever it was made (the conversation's card or the overview).
 *
 * Not persisted: after a reload the transcript is read again and the service is the authority
 * (`GET /sessions/{id}/plan`). The hash, not the session, is the key, so a revised plan is
 * undecided again.
 */

import { create } from 'zustand';
import { resetWithHistory } from './chatStore.ts';

interface PlanDecisionsState {
  byHash: Readonly<Record<string, 'approved' | 'declined'>>;
  /** Moves with every record, for selectors over the chat store that read this (see knownJobs). */
  revision: number;
  record: (hash: string, approved: boolean) => void;
  reset: () => void;
}

export const usePlanDecisions = create<PlanDecisionsState>()((set) => ({
  byHash: {},
  revision: 0,
  record: (hash, approved) =>
    set((s) => ({
      byHash: { ...s.byHash, [hash]: approved ? 'approved' : 'declined' },
      revision: s.revision + 1,
    })),
  reset: () => set({ byHash: {}, revision: 0 }),
}));

/** What is known of a plan's decision here; `undefined` for an undecided or unknown plan. */
export const decisionOf = (hash: string | null | undefined): 'approved' | 'declined' | undefined =>
  hash ? usePlanDecisions.getState().byHash[hash] : undefined;

export const usePlanDecisionsRevision = (): number => usePlanDecisions((s) => s.revision);

resetWithHistory(() => usePlanDecisions.getState().reset());
