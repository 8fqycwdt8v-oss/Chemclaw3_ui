/**
 * What the account's live activity says about a start time, how a very old run's ending is
 * recorded, and that a reset leaves none of it behind.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readActivity } from '../src/api/activity.ts';
import { forgetLocalHistory, newConversation, useChatStore } from '../src/state/chatStore.ts';
import { conversationStatus } from '../src/state/conversationStatus.ts';
import { checkJob } from '../src/state/jobReconcile.ts';
import { useActivitySnapshot, useKnownJobs } from '../src/state/knownJobs.ts';
import { runKey } from '../src/state/runs.ts';
import { usePrefsStore } from '../src/state/prefsStore.ts';
import { useToasts } from '../src/state/toasts.ts';
import type { StreamLeader } from '../src/state/jobStreamLeader.ts';

/** A snapshot with one running run in conversation `s1`, as the service shapes it. */
const job = (extra: Record<string, unknown>) => ({
  since: '2026-11-05T10:00:00Z',
  generated_at: '2026-11-05T11:00:00Z',
  sessions: [
    {
      session_id: 's1',
      owned: true,
      turn_running: false,
      queued: [],
      awaiting: 0,
      jobs_finished: [],
      jobs_running: [{ job_id: 'j1', kind: 'calc', state: 'running', ...extra }],
    },
  ],
});

/** The moment the person last looked at a conversation, set outright (`markViewed` only moves forward). */
function lookedAt(id: string, at: number): void {
  useChatStore.setState((s) => ({
    conversations: {
      ...s.conversations,
      [id]: { ...(s.conversations[id] as never as object), lastViewedAt: at } as never,
    },
  }));
}

beforeEach(() => {
  useKnownJobs.getState().clear();
  useActivitySnapshot.setState({ result: null, at: 0 });
  useChatStore.setState({ conversations: {}, order: [], activeId: null, jobFeed: [] });
});

describe('a run whose start the service did not give', () => {
  it.each([[{}], [{ started_at: 'soon' }], [{ started_at: 0 }], [{ started_at: -5 }]])(
    'has no start time (%j), not 1970',
    (extra) => {
      expect(readActivity(job(extra))?.jobs[0]?.startedAt).toBeNull();
    },
  );

  it('is counted from when this browser first saw it, and keeps that across snapshots', () => {
    const activity = readActivity(job({}));
    if (!activity) throw new Error('unreadable');
    useKnownJobs.getState().ingestActivity(activity, 1_000);
    useKnownJobs.getState().ingestActivity(activity, 9_000);
    expect(useKnownJobs.getState().jobs[runKey('j1', 's1')]?.startedAt).toBe(1_000);
  });

  it('never makes a conversation say it has run since 1970', () => {
    const conv = { ...newConversation(), id: 'c1', sessionId: 's1' };
    const status = conversationStatus(conv, {
      turn: undefined,
      held: undefined,
      jobFeed: [],
      viewing: false,
      knownJobs: [
        { jobId: 'a', startedAt: 0 },
        { jobId: 'b', startedAt: Number.NaN },
      ],
    });
    expect(status.state).toBe('calculating');
    expect(status.since).toBeNull();
  });
});

describe('an ending found for a run that is long over', () => {
  const leader = (): StreamLeader & { notes: unknown[] } => {
    const notes: unknown[] = [];
    return { notes, publish: (n: unknown) => notes.push(n) } as unknown as StreamLeader & {
      notes: unknown[];
    };
  };
  const done = async () => ({
    job_id: 'j1',
    status: 'completed',
    result: {},
    summary: '',
  });

  it('is backlog when it ended before the person last looked, and news when it ended after', async () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setSessionId(id, 's1');
    const looked = Date.now() - 60 * 60_000;
    lookedAt(id, looked);
    const startedAt = Date.now() - 20 * 60 * 60_000;

    const seen = leader();
    await checkJob(
      seen,
      { jobId: 'j1', sessionId: 's1', startedAt, endedAt: looked - 1_000 },
      async () => null,
      done as never,
    );
    expect(seen.notes[0]).toMatchObject({ backlog: true });

    // Launched 20 hours ago, ended 30 minutes ago: unread, however old the launch.
    const news = leader();
    await checkJob(
      news,
      { jobId: 'j1', sessionId: 's1', startedAt, endedAt: looked + 30 * 60_000 },
      async () => null,
      done as never,
    );
    expect(news.notes[0]).toMatchObject({ backlog: false });
  });

  it('is news when launched in the evening and ended overnight, read the next morning', async () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setSessionId(id, 's1');
    const evening = Date.parse('2026-11-05T17:00:00Z');
    // Looked at it just after launching; ended at 23:00; read at 09:00 the next day.
    lookedAt(id, evening + 5 * 60_000);
    useActivitySnapshot.setState({
      result: {
        state: 'ok',
        activity: {
          sessions: [],
          generatedAt: null,
          jobs: [
            {
              jobId: 'j1',
              sessionId: 's1',
              kind: 'calc',
              planStep: null,
              startedAt: evening,
              running: false,
              endedAt: Date.parse('2026-11-05T23:00:00Z'),
            },
          ],
        },
      },
      at: 0,
    });
    vi.useFakeTimers({ now: Date.parse('2026-11-06T09:00:00Z') });
    try {
      const out = leader();
      await checkJob(
        out,
        { jobId: 'j1', sessionId: 's1', startedAt: evening },
        async () => null,
        done as never,
      );
      expect(out.notes[0]).toMatchObject({ backlog: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never calls a run old for a launch of unknown time', async () => {
    const out = leader();
    await checkJob(
      out,
      { jobId: 'j1', sessionId: 's1', startedAt: 0 },
      async () => null,
      done as never,
    );
    expect(out.notes[0]).toMatchObject({ backlog: false });
  });

  it('is kept as seen, so it is neither unread nor announced', () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().setSessionId(id, 's'.repeat(32));
    useChatStore
      .getState()
      .pushJobFinished(
        { type: 'job_completed', job_id: 'old', session_id: '', summary: {} },
        's'.repeat(32),
        true,
      );
    expect(useChatStore.getState().jobFeed[0]).toMatchObject({ seen: true });
  });
});

describe('forgetting local history', () => {
  it('also empties the live activity, the snapshot and the notices', () => {
    useKnownJobs.setState({ jobs: { j1: { jobId: 'j1', sessionId: 's1', startedAt: 5 } } });
    useActivitySnapshot.setState({ result: { state: 'absent' }, at: 5 });
    useToasts.getState().push({
      id: 't',
      tone: 'ok',
      kind: 'answer',
      title: 'x',
      body: 'y',
      conversationId: 'c1',
    });
    vi.spyOn(useChatStore.persist, 'clearStorage').mockImplementation(() => undefined);

    forgetLocalHistory();

    expect(useKnownJobs.getState().jobs).toEqual({});
    expect(useActivitySnapshot.getState()).toMatchObject({ result: null, at: 0 });
    expect(useToasts.getState()).toMatchObject({ items: [], history: [] });
  });

  it('does not leave the details-in-notifications choice to the next person on the machine', () => {
    usePrefsStore.getState().setNotifyDetails(true);
    vi.spyOn(useChatStore.persist, 'clearStorage').mockImplementation(() => undefined);
    forgetLocalHistory();
    expect(usePrefsStore.getState().notifyDetails).toBe(false);
  });
});
