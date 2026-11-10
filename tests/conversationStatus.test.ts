/**
 * The status model: which of the eight states a conversation is in, and what each says.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore, type JobFeedItem } from '../src/state/chatStore.ts';
import {
  attentionCount,
  conversationStatus,
  laneOf,
  needsAttention,
  newestEventAt,
  parseStatusKey,
  statusKey,
  type StatusContext,
} from '../src/state/conversationStatus.ts';
import type { AssistantMessage, Conversation, LiveTurn, TraceEntry } from '../src/state/types.ts';

const NOW = 1_000_000_000_000;

const assistant = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: NOW - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'An answer.',
  confidence: null,
  unsupportedClaims: [],
  reviewRequired: false,
  verifiedBy: null,
  degradedConnectors: [],
  partialReason: null,
  queued: false,
  trace: [],
  latestPlan: null,
  latestPlanHash: null,
  latestPlanScope: null,
  endedAt: NOW - 5_000,
  error: null,
  ...over,
});

const conversation = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
  sessionId: 's'.repeat(32),
  sessionOrigin: 'local',
  title: 'Ligand screen',
  createdAt: 0,
  updatedAt: NOW - 5_000,
  lastViewedAt: NOW - 20_000,
  lastActivityAt: NOW - 20_000,
  messages: [{ id: 'u1', role: 'user', text: 'q', at: NOW - 10_000 }, assistant()],
  contextLost: false,
  ...over,
});

const ctx = (over: Partial<StatusContext> = {}): StatusContext => ({
  turn: undefined,
  held: undefined,
  jobFeed: [],
  viewing: false,
  now: NOW,
  ...over,
});

const turn = (messageId = 'a1', startedAt = NOW - 42_000): LiveTurn => ({
  conversationId: 'c1',
  messageId,
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt,
});

const launch = (jobId: string, at: number, extra: Partial<TraceEntry> = {}): TraceEntry => ({
  id: `t-${jobId}`,
  at,
  kind: 'job_started',
  job: { jobId, kind: 'calc' },
  ...extra,
});

const feedItem = (over: Partial<JobFeedItem> = {}): JobFeedItem => ({
  event: { type: 'job_completed', job_id: 'j1', summary: {} },
  sessionId: 's'.repeat(32),
  conversationId: 'c1',
  receivedAt: NOW - 1_000,
  seen: false,
  dismissed: false,
  ...over,
});

describe('the states', () => {
  it('is idle when nothing is new and nothing is running', () => {
    const quiet = conversation({ lastViewedAt: NOW });
    expect(conversationStatus(quiet, ctx())).toEqual({
      state: 'idle',
      runningJobs: 0,
      line: '',
      since: null,
    });
  });

  it('is answering while its turn runs, with the turn’s own sentence and start', () => {
    const streaming = assistant({
      status: 'streaming',
      streamedText: 'The pKa',
      finalText: null,
      endedAt: null,
    });
    const conv = conversation({
      messages: [{ id: 'u1', role: 'user', text: 'q', at: 1 }, streaming],
    });
    const status = conversationStatus(conv, ctx({ turn: turn() }));
    expect(status).toMatchObject({ state: 'answering', since: NOW - 42_000 });
    expect(status.line).toBe('Writing the answer');
  });

  it('names the tool a running turn is waiting on', () => {
    const calling = assistant({
      status: 'streaming',
      finalText: null,
      endedAt: null,
      trace: [
        {
          id: 't',
          at: 1,
          kind: 'tool_call',
          toolCall: { tool: 'xtb_opt', arguments: '{}' },
        },
      ],
    });
    const conv = conversation({
      messages: [{ id: 'u1', role: 'user', text: 'q', at: 1 }, calling],
    });
    expect(conversationStatus(conv, ctx({ turn: turn() })).line).toBe('Calling a tool · xtb_opt');
  });

  it('is in line for a held message, and for a turn still in the server’s queue', () => {
    const held = conversationStatus(
      conversation({ lastViewedAt: NOW }),
      ctx({ held: { text: 'x', since: NOW - 3_000, retryAt: null, attempts: 0 } }),
    );
    expect(held).toMatchObject({ state: 'in_line', since: NOW - 3_000 });
    expect(held.line).toBe('Waiting for a free slot — 4 of 4 answers are running');
    // A hold the service asked for says so, in the same words wherever it is shown.
    expect(
      conversationStatus(
        conversation({ lastViewedAt: NOW }),
        ctx({ held: { text: 'x', since: NOW, retryAt: NOW + 5_000, attempts: 1 } }),
      ).line,
    ).toBe('Waiting for a free slot on the server');

    const queued = assistant({
      status: 'streaming',
      streamedText: '',
      finalText: null,
      endedAt: null,
      queuePlace: { ticket: 3, position: 1 },
    });
    const conv = conversation({
      messages: [{ id: 'u1', role: 'user', text: 'q', at: 1 }, queued],
    });
    expect(conversationStatus(conv, ctx({ turn: turn() }))).toMatchObject({ state: 'in_line' });
  });

  it('is calculating while a run launched in a transcript is open, longest first', () => {
    const conv = conversation({
      lastViewedAt: NOW,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({ trace: [launch('j1', NOW - 70_000), launch('j2', NOW - 20_000)] }),
      ],
    });
    expect(conversationStatus(conv, ctx())).toEqual({
      state: 'calculating',
      runningJobs: 2,
      line: '2 calculations',
      since: NOW - 70_000,
    });
  });

  it('does not count a run that a transcript row or the feed has seen end', () => {
    const conv = conversation({
      lastViewedAt: NOW,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({
          trace: [
            launch('done-in-trace', NOW - 70_000),
            {
              id: 'e',
              at: NOW - 60_000,
              kind: 'job_completed',
              job: { jobId: 'done-in-trace' },
            },
            launch('done-in-feed', NOW - 50_000),
            launch('settled', NOW - 40_000, { job: { jobId: 'settled', settled: true } }),
          ],
        }),
      ],
    });
    const status = conversationStatus(
      conv,
      ctx({
        jobFeed: [
          feedItem({
            event: { type: 'job_completed', job_id: 'done-in-feed', summary: {} },
            seen: true,
            receivedAt: NOW - 100,
          }),
        ],
        viewing: true,
      }),
    );
    expect(status.runningJobs).toBe(0);
  });

  it('adds runs the tracker knows of, and counts a run once however many sources name it', () => {
    const conv = conversation({
      lastViewedAt: NOW,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({ trace: [launch('j1', NOW - 70_000)] }),
      ],
    });
    const status = conversationStatus(
      conv,
      ctx({
        knownJobs: [
          { jobId: 'j1', startedAt: NOW - 60_000 },
          { jobId: 'j9', startedAt: NOW - 90_000 },
        ],
      }),
    );
    expect(status.runningJobs).toBe(2);
    expect(status.since).toBe(NOW - 90_000);
  });

  it('is unread for an answer that ended after it was last looked at, and clears once viewed', () => {
    expect(conversationStatus(conversation(), ctx())).toMatchObject({
      state: 'unread',
      line: 'Answer ready',
    });
    expect(conversationStatus(conversation({ lastViewedAt: NOW }), ctx()).state).toBe('idle');
  });

  it('is unread for a run that reported while it was elsewhere', () => {
    const conv = conversation({
      lastViewedAt: NOW - 100_000,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: NOW - 200_000 },
        assistant({ endedAt: NOW - 150_000 }),
      ],
    });
    expect(conversationStatus(conv, ctx({ jobFeed: [feedItem()] }))).toMatchObject({
      state: 'unread',
      line: 'Calculation finished',
    });
  });

  it('reads a run the person stopped as stopped, never as a new result or a failure', () => {
    const base = {
      lastViewedAt: NOW - 20_000,
      messages: [
        { id: 'u1', role: 'user' as const, text: 'q', at: NOW - 200_000 },
        assistant({ endedAt: NOW - 150_000 }),
      ],
    };
    const cancelled = feedItem({
      event: { type: 'job_failed', job_id: 'j1', reason: '', outcome: 'cancelled' },
    });
    for (const seen of [true, false]) {
      expect(
        conversationStatus(conversation(base), ctx({ jobFeed: [{ ...cancelled, seen }] })),
      ).toMatchObject({ state: 'stopped', line: 'Calculation stopped' });
    }
    expect(laneOf('stopped')).toBeNull();
    expect(needsAttention('stopped')).toBe(false);
    expect(
      conversationStatus(conversation(base), ctx({ jobFeed: [cancelled], viewing: true })).state,
    ).toBe('idle');

    // The same ending read from a transcript row.
    const row: TraceEntry = {
      id: 'f',
      at: NOW - 1_000,
      kind: 'job_failed',
      jobFailure: { jobId: 'j1', reason: '', cancelled: true },
    };
    const fromTrace = conversation({
      ...base,
      messages: [
        { id: 'u1', role: 'user' as const, text: 'q', at: 1 },
        assistant({ endedAt: NOW - 150_000, trace: [row] }),
      ],
    });
    expect(conversationStatus(fromTrace, ctx()).state).toBe('stopped');
    const failedRow = { ...row, jobFailure: { jobId: 'j1', reason: 'boom' } };
    const failedConv = conversation({
      ...base,
      messages: [
        { id: 'u1', role: 'user' as const, text: 'q', at: 1 },
        assistant({ endedAt: NOW - 150_000, trace: [failedRow] }),
      ],
    });
    expect(conversationStatus(failedConv, ctx()).state).toBe('failed');
  });

  it('is nothing new while the person is looking at it', () => {
    expect(conversationStatus(conversation(), ctx({ viewing: true })).state).toBe('idle');
  });

  it('is failed for a run that failed or an answer that errored, until looked at', () => {
    const feedFailure = feedItem({
      event: { type: 'job_failed', job_id: 'j1', reason: 'did not converge' },
    });
    expect(conversationStatus(conversation(), ctx({ jobFeed: [feedFailure] })).state).toBe(
      'failed',
    );

    const errored = conversation({
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({
          status: 'error',
          endedAt: NOW - 1_000,
          error: { kind: 'agent', message: 'The tool host is unreachable' },
        }),
      ],
    });
    expect(conversationStatus(errored, ctx())).toMatchObject({
      state: 'failed',
      line: 'The tool host is unreachable',
    });
    expect(conversationStatus(errored, ctx({ viewing: true })).state).toBe('idle');
  });

  it('is needs-you for an open question or approval, whatever else is going on', () => {
    const asking = conversation({
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({
          trace: [
            { id: 'q', at: 1, kind: 'approval_request', approval: { prompt: 'Approve?' } },
            launch('j1', NOW - 10_000),
          ],
        }),
      ],
    });
    expect(conversationStatus(asking, ctx())).toMatchObject({
      state: 'needs_you',
      line: 'Plan waits for your decision',
      runningJobs: 1,
    });

    // A later message from the person answers it.
    const answered = conversation({
      lastViewedAt: NOW,
      messages: [...asking.messages, { id: 'u2', role: 'user', text: 'yes', at: 2 }],
    });
    expect(conversationStatus(answered, ctx()).state).not.toBe('needs_you');
  });

  it('does not call a plan the person may not decide theirs', () => {
    const planned = (author: string | null | undefined, over: Partial<Conversation> = {}) =>
      conversation({
        ...over,
        messages: [
          { id: 'u1', role: 'user', text: 'q', at: 1 },
          assistant({
            latestPlanAuthor: author,
            trace: [{ id: 'q', at: 1, kind: 'approval_request', approval: { prompt: 'Go?' } }],
          }),
        ],
      });
    const as = (viewer: string | null) => ctx({ viewer });
    // Their own plan, or one with no recorded author in their own conversation.
    expect(conversationStatus(planned('me'), as('me')).state).toBe('needs_you');
    expect(conversationStatus(planned(null), as('me')).state).toBe('needs_you');
    // Somebody else's plan in a shared conversation: only that person can decide it.
    expect(conversationStatus(planned('them'), as('me')).state).not.toBe('needs_you');
    // A member of someone else's conversation, plan recorded as the owner's.
    const member = { owner: 'them' };
    expect(conversationStatus(planned(null, { membership: member }), as('me')).state).not.toBe(
      'needs_you',
    );
    // An unknown reader is let through: the service is the gate.
    expect(conversationStatus(planned('them'), as(null)).state).toBe('needs_you');
    // A question is anyone's to answer.
    const question = conversation({
      membership: { owner: 'them' },
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({
          trace: [
            { id: 'q', at: 1, kind: 'question', question: { question: 'Which?', options: [] } },
          ],
        }),
      ],
    });
    expect(conversationStatus(question, as('me')).state).toBe('needs_you');
  });

  it('is interrupted for an answer a reload cut off that nothing is following', () => {
    const cut = conversation({
      lastViewedAt: NOW,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        assistant({ status: 'aborted', finalText: null, interruptedByReload: true }),
      ],
    });
    expect(conversationStatus(cut, ctx()).state).toBe('interrupted');
    expect(conversationStatus(cut, ctx({ turn: turn() })).state).toBe('answering');
  });
});

describe('the priority', () => {
  it('ranks needs-you over failed over answering over in-line over calculating over unread', () => {
    const base = (messages: Conversation['messages']) => conversation({ messages });
    const withJob = assistant({ trace: [launch('j1', NOW - 5_000)] });
    const user = { id: 'u1', role: 'user' as const, text: 'q', at: 1 };

    // calculating beats unread (the answer is also unread)
    expect(conversationStatus(base([user, withJob]), ctx()).state).toBe('calculating');
    // in line beats calculating
    expect(
      conversationStatus(
        base([user, withJob]),
        ctx({ held: { text: 'x', since: 1, retryAt: null, attempts: 0 } }),
      ).state,
    ).toBe('in_line');
    // a running turn beats a held message
    expect(
      conversationStatus(
        base([user, assistant({ id: 'a1', status: 'streaming', finalText: null, endedAt: null })]),
        ctx({
          turn: turn(),
          held: { text: 'x', since: 1, retryAt: null, attempts: 0 },
        }),
      ).state,
    ).toBe('answering');
    // an unacknowledged failure outranks everything that is merely running or new
    expect(
      conversationStatus(
        base([user, withJob]),
        ctx({
          jobFeed: [feedItem({ event: { type: 'job_failed', job_id: 'x', reason: 'r' } })],
        }),
      ).state,
    ).toBe('failed');
  });
});

describe('the cached scan and the key', () => {
  beforeEach(() => {
    useChatStore.setState({
      conversations: {},
      order: [],
      activeId: null,
      turns: {},
      heldSends: {},
      jobFeed: [],
    });
  });

  it('does not change its key when a token arrives', () => {
    const store = useChatStore.getState();
    const id = store.createConversation();
    store.appendUserMessage(id, 'q');
    const mid = store.startAssistantMessage(id);
    store.setTurn(id, { ...turn(mid), conversationId: id });
    store.appendTokens(id, mid, 'first');
    const before = statusKey(useChatStore.getState(), id, true);

    store.appendTokens(id, mid, ' more');
    store.appendTokens(id, mid, ' and more');

    expect(statusKey(useChatStore.getState(), id, true)).toBe(before);
    expect(parseStatusKey(before).state).toBe('answering');
  });

  it('round-trips through its key, and an unknown id is idle', () => {
    expect(parseStatusKey(statusKey(useChatStore.getState(), 'missing', true)).state).toBe('idle');
    expect(parseStatusKey('not json').state).toBe('idle');
  });

  it('counts conversations with news, not jobs, and not the one being read', () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    const stale = (id: string) =>
      useChatStore.setState((s) => ({
        conversations: {
          ...s.conversations,
          [id]: {
            ...(s.conversations[id] as Conversation),
            lastViewedAt: 1,
            messages: [
              { id: `${id}u`, role: 'user', text: 'q', at: 1 },
              assistant({ id: `${id}a`, endedAt: Date.now() }),
            ],
          },
        },
      }));
    stale(a);
    stale(b);
    useChatStore.setState({
      activeId: a,
      screenId: a,
      jobFeed: [
        feedItem({ conversationId: b, event: { type: 'job_completed', job_id: 'x', summary: {} } }),
        feedItem({ conversationId: b, event: { type: 'job_completed', job_id: 'y', summary: {} } }),
        feedItem({
          conversationId: null,
          event: { type: 'job_completed', job_id: 'z', summary: {} },
        }),
      ],
    });

    // B once (two jobs), the detached one once; A is on screen.
    expect(attentionCount(useChatStore.getState(), true)).toBe(2);
    // With the tab hidden, A is news too.
    expect(attentionCount(useChatStore.getState(), false)).toBe(3);
  });

  it('moves its newest-event marker only when an answer ends or a run reports', () => {
    const conv = conversation();
    expect(newestEventAt(conv, [])).toBe(NOW - 5_000);
    expect(newestEventAt(conv, [feedItem({ receivedAt: NOW })])).toBe(NOW);
    expect(newestEventAt(conv, [feedItem({ conversationId: 'other', receivedAt: NOW + 5 })])).toBe(
      NOW - 5_000,
    );
  });
});
