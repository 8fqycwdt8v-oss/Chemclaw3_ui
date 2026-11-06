/**
 * A report's ending names the artefact it wrote (`exhibit_id`) and its note, and the card offers
 * Open report from it. The user stream's ending may predate carrying them; the run registry, asked
 * for the run in its own conversation, still has them. So a completion that lacks them is read
 * once more before it is published, and published as it came if that read fails.
 */

import type { TokenGetter } from '../api/client.ts';
import { api } from '../api/client.ts';
import type { JobSummary, JobTerminalEvent } from '../../shared/events.ts';
import { useChatStore } from './chatStore.ts';
import { useActivitySnapshot } from './knownJobs.ts';

/**
 * What a report's summary carries beyond the headline. Taken from the registry's result by name,
 * never wholesale, so a result cannot overwrite what the ending itself said.
 */
/** How long an ending waits for the registry's read of its report before it is published without. */
const REPORT_READ_MS = 4_000;

const REPORT_FIELDS = ['exhibit_id', 'note_id', 'note_ref', 'template', 'degraded'] as const;

/**
 * The kind of a run, from the snapshot or the launch row of its conversation; `''` when neither
 * says. The contract names no report kind, so a kind that names one is read as one.
 */
export function kindOfRun(jobId: string, sessionId: string): string {
  const snapshot = useActivitySnapshot.getState().result;
  if (snapshot?.state === 'ok') {
    const listed = snapshot.activity.jobs.find(
      (j) => j.jobId === jobId && j.sessionId === sessionId,
    );
    if (listed?.kind) return listed.kind;
  }
  const conversation = Object.values(useChatStore.getState().conversations).find(
    (c) => c.sessionId === sessionId,
  );
  for (const message of conversation?.messages ?? []) {
    if (message.role !== 'assistant') continue;
    for (const entry of message.trace) {
      if (entry.kind === 'job_started' && entry.job?.jobId === jobId && entry.job.kind) {
        return entry.job.kind;
      }
    }
  }
  return '';
}

/** Whether a completion should be read again for its report: it names no artefact and may be one. */
export function wantsReportLink(event: JobTerminalEvent, sessionId: string): boolean {
  if (event.type !== 'job_completed') return false;
  const summary = event.summary as JobSummary | undefined;
  if (typeof summary?.exhibit_id === 'string' && summary.exhibit_id) return false;
  const kind = kindOfRun(event.job_id, sessionId);
  return kind === '' || /report/i.test(kind);
}

export async function withReportLink(
  auth: TokenGetter,
  event: JobTerminalEvent,
  sessionId: string,
): Promise<JobTerminalEvent> {
  if (event.type !== 'job_completed' || !wantsReportLink(event, sessionId)) return event;
  try {
    // Bounded: this holds up the frames behind it, and a registry that does not answer must cost
    // the link, not the ending.
    const status = await Promise.race([
      api.getJob(event.job_id, auth, sessionId),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('registry read timed out')), REPORT_READ_MS),
      ),
    ]);
    if (status.status !== 'completed') return event;
    const result = (status.result ?? {}) as Record<string, unknown>;
    const added: Record<string, unknown> = {};
    for (const field of REPORT_FIELDS) {
      if (result[field] !== undefined && result[field] !== '') added[field] = result[field];
    }
    if (Object.keys(added).length === 0) return event;
    return { ...event, summary: { ...added, ...event.summary } as JobSummary };
  } catch {
    return event;
  }
}
