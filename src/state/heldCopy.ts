/**
 * What a message held for a slot says about its wait, in one place so the sidebar row, the
 * composer and the transcript cannot tell two stories. A hold the service asked for (it turned the
 * message away, or told the browser when to try again) is a wait on the server; one this browser
 * imposed itself is a wait on the person's own running answers, with the real count.
 */

import { MAX_PARALLEL_TURNS } from './turns.ts';
import type { HeldSend } from './types.ts';

/** Whether the service, not this browser's count, is what the message waits on. */
export const heldByService = (held: Pick<HeldSend, 'attempts' | 'retryAt'>): boolean =>
  held.attempts > 0 || held.retryAt !== null;

/** `Waiting for a free slot on the server`, or the browser's own count of running answers. */
export function heldLine(held: Pick<HeldSend, 'attempts' | 'retryAt'>, running: number): string {
  return heldByService(held)
    ? 'Waiting for a free slot on the server'
    : `Waiting for a free slot — ${running} of ${MAX_PARALLEL_TURNS} answers are running`;
}
