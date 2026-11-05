/**
 * The account-wide activity snapshot (`GET /activity`) in this browser: the runs it reports feed
 * the same tracker and status model as the ones this tab launched, and the last snapshot is kept
 * for the activity board. Read when this tab takes over the job streams and while the board is
 * open. A service without the route leaves everything as the local view built it.
 */

import { create } from 'zustand';
import { fetchActivity, type ActivityResult } from '../api/activity.ts';
import type { TokenGetter } from '../api/client.ts';
import { useKnownJobs } from './knownJobs.ts';

interface SnapshotState {
  /** The newest answer; `null` before the first. */
  result: ActivityResult | null;
  /** When it came (epoch ms). */
  at: number;
}

export const useActivitySnapshot = create<SnapshotState>()(() => ({ result: null, at: 0 }));

/** Ask once, and apply it only if the service gave a snapshot: an absence must not wipe known runs. */
export async function refreshActivity(auth: TokenGetter): Promise<ActivityResult> {
  const result = await fetchActivity(auth);
  if (result.state === 'ok') useKnownJobs.getState().ingestActivity(result.activity);
  useActivitySnapshot.setState({ result, at: Date.now() });
  return result;
}
