/**
 * A report's ending names the artefact it wrote, and the card's Open report needs it. The user
 * stream's completion may not carry it, so the registry is asked once, in the run's own
 * conversation; the ending is never lost to that read.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeEvent, type JobTerminalEvent } from '../shared/events.ts';
import { api, type DurableJobStatus } from '../src/api/client.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { withReportLink, wantsReportLink } from '../src/state/reportLink.ts';

const SID = 'a'.repeat(32);
const EXHIBIT = 'xb-0123456789abcdef';
const auth = async () => null;

const completion = (summary: Record<string, unknown> = {}): JobTerminalEvent =>
  normalizeEvent({
    type: 'job_completed',
    job_id: 'j1',
    session_id: SID,
    summary,
  }) as JobTerminalEvent;

const registry = (result: Record<string, unknown>): DurableJobStatus => ({
  job_id: 'j1',
  status: 'completed',
  summary: '',
  result,
  calc_refs: [],
  rationale: '',
});

function launched(kind: string): void {
  const store = useChatStore.getState();
  const id = store.createConversation();
  store.setSessionId(id, SID);
  store.appendUserMessage(id, 'write the report');
  const mid = store.startAssistantMessage(id);
  store.applyEvent(id, mid, { type: 'job_started', job_id: 'j1', kind });
  store.finishTurn(id, mid, 'done');
}

beforeEach(() => {
  useChatStore.setState({ conversations: {}, order: [], activeId: null, jobFeed: [] });
});
afterEach(() => vi.restoreAllMocks());

describe('a completion read again for its report', () => {
  it('takes the artefact and note the registry holds when the ending names none', async () => {
    launched('development_report');
    const getJob = vi
      .spyOn(api, 'getJob')
      .mockResolvedValue(registry({ exhibit_id: EXHIBIT, note_id: 'n1', note_ref: 'note:n1' }));
    const event = await withReportLink(auth, completion(), SID);
    // In the run's own conversation, which is what lets the service keep the artefact's id.
    expect(getJob).toHaveBeenCalledWith('j1', auth, SID);
    expect(event).toMatchObject({
      summary: { exhibit_id: EXHIBIT, note_id: 'n1', note_ref: 'note:n1' },
    });
  });

  it('leaves what the ending itself said alone', async () => {
    launched('development_report');
    vi.spyOn(api, 'getJob').mockResolvedValue(registry({ note_id: 'from-registry', extra: 1 }));
    const event = await withReportLink(auth, completion({ note_id: 'from-frame' }), SID);
    expect(event).toMatchObject({ summary: { note_id: 'from-frame' } });
    // And takes nothing it was not asked for.
    expect((event as { summary: Record<string, unknown> }).summary.extra).toBeUndefined();
  });

  it('does not ask when the ending already names the artefact, or the run is no report', async () => {
    const getJob = vi.spyOn(api, 'getJob').mockResolvedValue(registry({ exhibit_id: EXHIBIT }));
    await withReportLink(auth, completion({ exhibit_id: EXHIBIT }), SID);
    launched('xtb optimisation');
    expect(wantsReportLink(completion(), SID)).toBe(false);
    await withReportLink(auth, completion(), SID);
    expect(getJob).not.toHaveBeenCalled();
  });

  it('asks when the kind is not known, since a report may be the run', () => {
    expect(wantsReportLink(completion(), SID)).toBe(true);
  });

  it('publishes the ending as it came when the registry cannot be read', async () => {
    launched('development_report');
    vi.spyOn(api, 'getJob').mockRejectedValue(new Error('down'));
    const original = completion();
    expect(await withReportLink(auth, original, SID)).toBe(original);
  });

  it('does not wait on a registry that never answers', async () => {
    launched('development_report');
    vi.useFakeTimers();
    try {
      vi.spyOn(api, 'getJob').mockReturnValue(new Promise(() => undefined));
      const original = completion();
      const settled = withReportLink(auth, original, SID);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await settled).toBe(original);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never touches a failure', async () => {
    const getJob = vi.spyOn(api, 'getJob');
    const failure = normalizeEvent({
      type: 'job_failed',
      job_id: 'j1',
      session_id: SID,
      reason: 'x',
    }) as JobTerminalEvent;
    expect(await withReportLink(auth, failure, SID)).toBe(failure);
    expect(getJob).not.toHaveBeenCalled();
  });
});
