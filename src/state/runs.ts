/**
 * What identifies one run, shared by the feed, the known-run map, the tracker and the status
 * model so they cannot disagree.
 *
 * A job id is a hash of the request, so the same id can name a run in two conversations, and the
 * service may re-execute a failed run under the id it already had: the id alone is neither unique
 * nor stable. A run is its job id in its conversation (`runKey`), and one launch of it is told
 * apart from the next by the `seq` the service puts in the id of the frames it sends.
 */

/** The map key of a run: its job id in its conversation. */
export const runKey = (jobId: string, sessionId: string | null | undefined): string =>
  `${jobId}\u0000${sessionId ?? ''}`;

/** Whether launch count `a` is later than `b`; both are digit strings that may exceed 2^53. */
export function seqNewer(a: string, b: string): boolean {
  const x = a.replace(/^0+(?=\d)/, '');
  const y = b.replace(/^0+(?=\d)/, '');
  return x.length === y.length ? x > y : x.length > y.length;
}

/** An object that takes any key as data, so `__proto__` and `constructor` are ordinary ids. */
export const dictionary = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

/**
 * When this browser last saw each run end, by run: the newest ending of a feed. A run whose start
 * is later than that is a later launch of it, and the ending does not close it
 * (`closedBy`).
 */
export function feedEndings(
  feed: readonly { event: { job_id: string }; sessionId: string; receivedAt: number }[],
): Map<string, number> {
  const at = new Map<string, number>();
  for (const item of feed) {
    const key = runKey(item.event.job_id, item.sessionId);
    at.set(key, Math.max(at.get(key) ?? 0, item.receivedAt));
  }
  return at;
}

/** Whether an ending seen at `endedAt` closes a launch that began at `startedAt` (0: unknown). */
export const closedBy = (endedAt: number | undefined, startedAt: number): boolean =>
  endedAt !== undefined && !(startedAt > endedAt);
