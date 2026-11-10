/**
 * Writing a conversation's filing once it has a session, and again when the service did not
 * answer it. Its own module, loaded when a filing is waiting, so none of it is in the first load.
 */

import type { TokenGetter } from '../api/client.ts';
import { sleep } from '../lib/backoff.ts';
import { patchSession } from '../api/projects.ts';
import { useChatStore } from './chatStore.ts';
import { isRefusal, setPlacement } from './projects.ts';

let flushing: Promise<number> | null = null;

/**
 * Write the placements chosen before a conversation had a session, now that it has one. A refused
 * placement is dropped (the service decides where a conversation is filed); one the service did not
 * answer stays pending. Resolves to how many are still waiting for a retry.
 */
export function flushPlacements(auth: TokenGetter): Promise<number> {
  flushing ??= (async () => {
    let waiting = 0;
    for (const c of Object.values(useChatStore.getState().conversations)) {
      if (!c.projectPending || !c.sessionId) continue;
      const projectId = c.projectId ?? null;
      const res = await patchSession(auth, c.sessionId, { project_id: projectId });
      const now = useChatStore.getState().conversations[c.id];
      if (!now || (now.projectId ?? null) !== projectId) continue;
      if (res.ok) setPlacement(c.id, projectId, false);
      else if (isRefusal(res.status)) setPlacement(c.id, null, false);
      else waiting += 1;
    }
    return waiting;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}

/** The first wait before a filing the service did not answer is written again, and the longest. */
export const PLACEMENT_RETRY_START_MS = 30_000;
export const PLACEMENT_RETRY_CAP_MS = 10 * 60_000;

/**
 * The wait before retry `attempt` (0-based): double from `PLACEMENT_RETRY_START_MS`, capped at
 * `PLACEMENT_RETRY_CAP_MS`, spread by up to 20 % either way so tabs and devices that lost the
 * service together do not return together. Never past the cap.
 */
export function placementRetryDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(
    PLACEMENT_RETRY_CAP_MS,
    PLACEMENT_RETRY_START_MS * 2 ** Math.min(attempt, 10),
  );
  return Math.min(PLACEMENT_RETRY_CAP_MS, base * (0.8 + random() * 0.4));
}

/**
 * Write the waiting placements now and, while the service leaves any unanswered, again after a
 * growing wait. A round that settles some filing starts the wait over. Until aborted.
 */
export async function keepFlushingPlacements(
  auth: TokenGetter,
  signal: AbortSignal,
  random: () => number = Math.random,
): Promise<void> {
  let attempt = 0;
  let before = Number.POSITIVE_INFINITY;
  while (!signal.aborted) {
    const waiting = await flushPlacements(auth);
    if (waiting === 0) return;
    if (waiting < before) attempt = 0;
    before = waiting;
    await sleep(placementRetryDelay(attempt, random), signal);
    attempt += 1;
  }
}
