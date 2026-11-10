/**
 * Where an event is shown: nothing for the conversation in front, a toast when the tab is in front,
 * an OS notification when it is not (and only the leader's for a run's ending).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bodyOf,
  closeAllNotifications,
  deliver,
  eventForJob,
  eventForTurn,
  firstLine,
  genericBodyOf,
  setLeaderCheck,
  summaryLine,
  type NotifyEvent,
} from '../src/state/notifyEvents.ts';
import {
  forgetLocalHistory,
  newConversation,
  useChatStore,
  type JobFeedItem,
} from '../src/state/chatStore.ts';
import { resetProjects, useProjects } from '../src/state/projects.ts';
import { useToasts } from '../src/state/toasts.ts';
import { usePrefsStore } from '../src/state/prefsStore.ts';
import { setNavigator } from '../src/lib/navigateRef.ts';
import type { AssistantMessage, Conversation } from '../src/state/types.ts';

const assistant = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: 1,
  status: 'done',
  streamedText: '',
  finalText: '# Result\n\nThe yield is 82 %.\nMore.',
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
  endedAt: 2,
  error: null,
  ...over,
});

const conv = (over: Partial<Conversation> = {}): Conversation => ({
  ...newConversation(),
  id: 'c1',
  title: 'Ligand screen',
  messages: [{ id: 'u', role: 'user', text: 'q', at: 0 }, assistant()],
  ...over,
});

const hide = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
};

let shown: { title: string; body: string; tag: string; onclick?: () => void; closed: boolean }[] =
  [];

class FakeNotification {
  static permission: NotificationPermission = 'granted';
  onclick: (() => void) | null = null;
  closed = false;
  constructor(title: string, options: { body: string; tag: string }) {
    const record = { title, ...options, closed: false } as (typeof shown)[number];
    shown.push(record);
    Object.defineProperty(this, 'onclick', {
      set: (fn: () => void) => (record.onclick = fn),
      get: () => record.onclick ?? null,
    });
  }
  close(): void {
    const last = shown.at(-1);
    if (last) last.closed = true;
  }
}

const event = (over: Partial<NotifyEvent> = {}): NotifyEvent => ({
  kind: 'answer',
  conversationId: 'c1',
  tag: 'answer:a1',
  title: 'Answer ready',
  detail: 'The yield is 82 %.',
  local: true,
  ...over,
});

/** A narrow window: no sidebar column, so nothing is already on screen for a needs-you event. */
const narrow = (() => ({ matches: false })) as unknown as typeof window.matchMedia;

beforeEach(() => {
  window.matchMedia = narrow;
  shown = [];
  (globalThis as Record<string, unknown>).Notification = FakeNotification;
  resetProjects();
  useToasts.setState({ items: [], history: [] });
  const c = conv();
  useChatStore.setState({
    conversations: { c1: c, c2: { ...conv({ id: 'c2', title: 'Other' }) } },
    order: ['c1', 'c2'],
    activeId: 'c2',
    screenId: null,
    notifyOnJobComplete: true,
  });
  hide(false);
  setLeaderCheck(() => true);
});
afterEach(() => {
  usePrefsStore.setState({ notifyDetails: false });
  localStorage.clear();
  delete (globalThis as Record<string, unknown>).Notification;
  window.matchMedia = narrow;
  hide(false);
  setLeaderCheck(() => true);
  setNavigator(null);
});

describe('what an ended turn means', () => {
  it('does not call a reply ready while a calculation it launched is still open', () => {
    const open = conv({
      messages: [
        { id: 'u', role: 'user', text: 'q', at: 0 },
        assistant({
          trace: [{ id: 't', at: 1, kind: 'job_started', job: { jobId: 'j1', kind: 'calc' } }],
        }),
      ],
    });
    const event = eventForTurn(open, 'a1');
    expect(event).toMatchObject({ kind: 'answer', title: 'Started a calculation', running: true });
    expect(genericBodyOf(event as NotifyEvent)).toBe('Reply ready, calculation running');

    const settled = conv({
      messages: [
        { id: 'u', role: 'user', text: 'q', at: 0 },
        assistant({
          trace: [
            {
              id: 't',
              at: 1,
              kind: 'job_started',
              job: { jobId: 'j1', kind: 'calc', settled: true },
            },
          ],
        }),
      ],
    });
    expect(eventForTurn(settled, 'a1')).toMatchObject({ title: 'Answer ready' });
  });

  it('is the first line of the answer, with markup taken off', () => {
    expect(eventForTurn(conv(), 'a1')).toMatchObject({
      kind: 'answer',
      tag: 'answer:a1',
      detail: 'Result',
      local: true,
    });
    expect(firstLine('\n\n  > **bold** idea  ')).toBe('bold idea');
    expect(firstLine('x'.repeat(200), 10)).toBe('xxxxxxxxx…');
  });

  it('is a question or a decision when the answer asks one', () => {
    const asking = conv({
      messages: [
        { id: 'u', role: 'user', text: 'q', at: 0 },
        assistant({
          trace: [{ id: 't', at: 1, kind: 'approval_request', approval: { prompt: 'Go?' } }],
        }),
      ],
    });
    expect(eventForTurn(asking, 'a1')).toMatchObject({
      kind: 'needs_you',
      detail: 'A plan needs your decision',
    });
  });

  it('says nothing when the answer is gone, as when a held message is taken back out', () => {
    // The newest answer left is the previous, finished one: it must not be announced again.
    expect(eventForTurn(conv(), 'the-discarded-one')).toBeNull();
  });

  it('does not call a plan that is somebody else’s to decide this person’s', () => {
    const planned = (author: string | null): Conversation =>
      conv({
        messages: [
          { id: 'u', role: 'user', text: 'q', at: 0 },
          assistant({
            latestPlanAuthor: author,
            finalText: 'Here is the plan.',
            trace: [{ id: 't', at: 1, kind: 'approval_request', approval: { prompt: 'Go?' } }],
          }),
        ],
      });
    useChatStore.setState({ viewer: 'me' });
    expect(eventForTurn(planned('me'), 'a1')).toMatchObject({ kind: 'needs_you' });
    expect(eventForTurn(planned('them'), 'a1')).toMatchObject({ kind: 'answer' });
  });

  it('is a failure for an error, and nothing for a stop or a reload cut', () => {
    const failed = conv({
      messages: [
        { id: 'u', role: 'user', text: 'q', at: 0 },
        assistant({
          status: 'error',
          error: { kind: 'capacity', message: 'The model timed out.' },
        }),
      ],
    });
    expect(eventForTurn(failed, 'a1')).toMatchObject({
      kind: 'answer_failed',
      detail: 'The model timed out.',
    });
    const cut = conv({
      messages: [
        { id: 'u', role: 'user', text: 'q', at: 0 },
        assistant({ status: 'error', error: { kind: 'turn_interrupted', message: 'cut' } }),
      ],
    });
    expect(eventForTurn(cut, 'a1')).toBeNull();
    const stopped = conv({
      messages: [{ id: 'u', role: 'user', text: 'q', at: 0 }, assistant({ status: 'aborted' })],
    });
    expect(eventForTurn(stopped, 'a1')).toBeNull();
  });
});

describe('what an ended run means', () => {
  const item = (event: JobFeedItem['event']): JobFeedItem => ({
    event,
    sessionId: 's',
    conversationId: 'c1',
    receivedAt: 1,
    seen: false,
    dismissed: false,
  });

  it('reads a result summary in a few words, and a failure by its reason', () => {
    expect(summaryLine({ headline: 'ΔG = −12.3 kJ/mol' })).toBe('ΔG = −12.3 kJ/mol');
    expect(summaryLine({ total_energy_hartree: -76.123456, converged: false })).toBe(
      'Energy -76.12346 Eh, not converged',
    );
    expect(summaryLine({})).toBe('');
    expect(
      eventForJob(item({ type: 'job_completed', job_id: 'j1', summary: { headline: 'Done' } })),
    ).toMatchObject({
      kind: 'job_completed',
      tag: `j1:s:1`,
      detail: 'Done',
      local: false,
    });
    expect(
      eventForJob(item({ type: 'job_failed', job_id: 'j2', reason: 'Out of memory' })),
    ).toMatchObject({
      kind: 'job_failed',
      detail: 'Out of memory',
    });
  });

  it('tells the same job id apart across conversations and across launches without a seq', () => {
    const ended = { type: 'job_completed', job_id: 'j1', summary: {} } as const;
    const at = (over: Partial<JobFeedItem>): string =>
      eventForJob({ ...item(ended), ...over })?.tag ?? '';
    expect(at({ sessionId: 's1' })).not.toBe(at({ sessionId: 's2' }));
    expect(at({ receivedAt: 1 })).not.toBe(at({ receivedAt: 2 }));
    expect(at({ seq: '5-1', receivedAt: 1 })).toBe(at({ seq: '5-1', receivedAt: 99 }));
  });

  it('puts the project and the title before the detail', () => {
    useProjects.setState({
      status: 'ready',
      projects: [{ id: 'p1', name: 'Suzuki', color: 'sky', archived: false }],
    });
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        c1: { ...(s.conversations.c1 as Conversation), projectId: 'p1' },
      },
    }));
    expect(bodyOf(event())).toBe('Suzuki · Ligand screen: The yield is 82 %.');
    expect(bodyOf(event({ conversationId: 'c2' }))).toBe('Other: The yield is 82 %.');
    expect(bodyOf(event({ conversationId: null, detail: '' }))).toBe('Answer ready');
  });
});

describe('where it is shown', () => {
  it('nowhere for the conversation in front of the person', () => {
    useChatStore.setState({ activeId: 'c1', screenId: 'c1' });
    deliver(event());
    expect(useToasts.getState().items).toEqual([]);
    expect(shown).toEqual([]);
  });

  it('a toast, not silence, on a panel route where the last conversation opened is not in front', () => {
    useChatStore.setState({ activeId: 'c1', screenId: null });
    deliver(event());
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['answer:a1']);
  });

  it('stacks a run that ended in another conversation, since nothing else on screen says it', () => {
    useChatStore.setState({ screenId: 'c2' });
    deliver(
      event({ tag: 'j1', kind: 'job_completed', title: 'Calculation finished', local: false }),
    );
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['j1']);
  });

  it('does not stack what a visible surface already says, and keeps it in the history', () => {
    // What needs the person is a row in the sidebar column once there is one.
    useChatStore.setState({ screenId: null });
    window.matchMedia = ((q: string) => ({
      matches: q === '(min-width: 1024px)',
    })) as typeof window.matchMedia;
    deliver(event({ tag: 'f1', kind: 'answer_failed', title: 'Answer failed' }));
    expect(useToasts.getState().items).toEqual([]);
    expect(useToasts.getState().history.map((t) => t.id)).toEqual(['f1']);
    // News alone has no row, so it still gets its notice.
    deliver(event({ tag: 'n1' }));
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['n1']);
  });

  it('as a toast when the tab is in front but the work is elsewhere, one per event', () => {
    deliver(event());
    deliver(event());
    deliver(event({ tag: 'j1', kind: 'job_failed', title: 'Calculation failed', local: false }));
    expect(useToasts.getState().items.map((t) => [t.id, t.tone, t.conversationId])).toEqual([
      ['answer:a1', 'ok', 'c1'],
      ['j1', 'danger', 'c1'],
    ]);
    expect(shown).toEqual([]);
  });

  it('keeps every notice of a burst, newest last, for the one card that counts them', () => {
    for (const n of [1, 2, 3, 4]) deliver(event({ tag: `t${n}` }));
    expect(useToasts.getState().items.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4']);
  });

  it('as an OS notification when the tab is hidden, opted in, and permitted', () => {
    hide(true);
    deliver(event());
    // Generic unless details were asked for: nothing of the answer, the project, the summary or the
    // conversation's title (which starts as the person's own question).
    expect(shown.map((n) => [n.title, n.tag, n.body])).toEqual([
      ['Chemclaw', 'answer:a1', 'Answer ready'],
    ]);
    expect(useToasts.getState().items).toEqual([]);
  });

  it('names a conversation in a generic notification only when the person named it themselves', () => {
    hide(true);
    useChatStore.setState((s) => ({
      conversations: {
        ...s.conversations,
        c1: { ...(s.conversations.c1 as Conversation), customTitle: true },
      },
    }));
    deliver(event());
    expect(shown.map((n) => n.body)).toEqual(['Answer ready in Ligand screen']);
  });

  it('says what it is about only when the person opted in to details', () => {
    hide(true);
    usePrefsStore.getState().setNotifyDetails(true);
    deliver(event());
    expect(shown.map((n) => [n.title, n.body])).toEqual([
      ['Answer ready', 'Ligand screen: The yield is 82 %.'],
    ]);
    usePrefsStore.getState().setNotifyDetails(false);
  });

  it('keeps every generic body free of the content, for all six kinds', () => {
    for (const [kind, body] of [
      ['answer', 'Answer ready'],
      ['needs_you', 'Needs your input'],
      ['answer_failed', 'Answer failed'],
      ['job_completed', 'Calculation finished'],
      ['job_failed', 'Calculation failed'],
      ['job_ended', 'Calculation ended'],
    ] as const) {
      expect(genericBodyOf(event({ kind, title: 'A secret title', detail: 'secret detail' }))).toBe(
        body,
      );
    }
  });

  it('gives each kind the tone a person reads it by', () => {
    const tones = Object.fromEntries(
      (
        [
          'answer',
          'needs_you',
          'answer_failed',
          'job_completed',
          'job_failed',
          'job_ended',
        ] as const
      ).map((kind) => {
        useToasts.setState({ items: [], history: [] });
        deliver(event({ kind, tag: kind }));
        return [kind, useToasts.getState().items[0]?.tone];
      }),
    );
    expect(tones).toEqual({
      answer: 'ok',
      needs_you: 'warn',
      answer_failed: 'danger',
      job_completed: 'ok',
      job_failed: 'danger',
      job_ended: 'warn',
    });
  });

  it('puts only the word Chemclaw in the title of an OS notification without the opt-in', () => {
    hide(true);
    deliver(event({ title: 'My private question', detail: 'secret' }));
    expect(shown[0]?.title).toBe('Chemclaw');
    expect(shown[0]?.body).not.toContain('secret');
  });

  it('reads a malformed run ending as saying nothing rather than throwing', () => {
    const item = {
      event: { type: 'job_failed', job_id: 7, reason: { not: 'a string' } },
      sessionId: 's',
      conversationId: 5,
      receivedAt: 1,
      seen: false,
      dismissed: false,
    } as unknown as JobFeedItem;
    expect(eventForJob(item)).toMatchObject({ detail: 'The run failed', conversationId: null });
  });

  it('not without the opt-in, or without permission', () => {
    hide(true);
    useChatStore.setState({ notifyOnJobComplete: false });
    deliver(event());
    useChatStore.setState({ notifyOnJobComplete: true });
    FakeNotification.permission = 'default';
    deliver(event({ tag: 'b' }));
    FakeNotification.permission = 'granted';
    expect(shown).toEqual([]);
  });

  it('a run’s ending only from the leader tab; a turn this tab ran from this tab', () => {
    hide(true);
    setLeaderCheck(() => false);
    deliver(event({ tag: 'j1', kind: 'job_completed', local: false }));
    expect(shown).toEqual([]);
    deliver(event({ tag: 'answer:a2', local: true }));
    expect(shown.map((n) => n.tag)).toEqual(['answer:a2']);
  });

  it('a click focuses the window and goes through the router, not a reload', () => {
    const navigate = vi.fn();
    setNavigator(navigate);
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    hide(true);
    deliver(event());
    shown[0]?.onclick?.();
    expect(focus).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/c/c1');
    expect(shown[0]?.closed).toBe(true);
    focus.mockRestore();
  });
});

describe('what leaves with the account', () => {
  it('keeps the details choice per account, and forgets every account’s at sign-out', () => {
    usePrefsStore.getState().loadNotifyDetails('oid-a');
    usePrefsStore.getState().setNotifyDetails(true);
    expect(localStorage.getItem('chemclaw3.notify-details.oid-a')).toBe('on');

    usePrefsStore.getState().loadNotifyDetails('oid-b');
    expect(usePrefsStore.getState().notifyDetails).toBe(false);

    usePrefsStore.getState().loadNotifyDetails('oid-a');
    expect(usePrefsStore.getState().notifyDetails).toBe(true);

    forgetLocalHistory();
    expect(usePrefsStore.getState().notifyDetails).toBe(false);
    expect(localStorage.getItem('chemclaw3.notify-details.oid-a')).toBeNull();
  });

  it('closes the notifications it posted when the history is forgotten', () => {
    hide(true);
    deliver(event({ tag: 'n1' }));
    deliver(event({ tag: 'n2' }));
    expect(shown.map((n) => n.closed)).toEqual([false, false]);

    closeAllNotifications();
    // The fake closes the last record; every posted handle was asked.
    expect(shown.at(-1)?.closed).toBe(true);
  });
});
