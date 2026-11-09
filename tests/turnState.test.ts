/**
 * The pieces of the per-conversation turn model that are not a whole turn: how the service's cap
 * is told apart from its rate limit, what deleting a conversation takes with it, and which
 * conversations a reload recovers.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { errorFromStatus } from '../src/api/errors.ts';
import { useChatStore } from '../src/state/chatStore.ts';
import { useExhibitPane } from '../src/state/exhibitPane.ts';
import { eventStreamBudget } from '../src/hooks/useJobStreams.ts';
import { logger } from '../src/lib/logger.ts';
import { interruptedKey } from '../src/state/turns.ts';
import type { LiveTurn } from '../src/state/types.ts';

const turn = (conversationId: string, over: Partial<LiveTurn> = {}): LiveTurn => ({
  conversationId,
  messageId: `m-${conversationId}`,
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt: 0,
  ...over,
});

beforeEach(() => {
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    drafts: {},
    turns: {},
    budgetLocked: {},
    accountLock: false,
    heldSends: {},
    banners: {},
    accountBanner: null,
    jobStreamsThrottled: false,
  });
});

describe('the 429s', () => {
  it('calls the per-user turn cap by its own kind, though it carries a Retry-After', () => {
    const error = errorFromStatus(
      429,
      'too many concurrent turns for this user; wait for one to finish',
      '3',
    );
    expect(error.kind).toBe('actor_turn_cap');
    expect(error.retryAfterSeconds).toBe(3);
  });

  it('still calls any other 429 with a Retry-After the rate limiter', () => {
    expect(errorFromStatus(429, 'too many requests', '3').kind).toBe('rate_limited');
    expect(errorFromStatus(429, 'user token budget exhausted').kind).toBe('budget_exhausted');
  });
});

describe('deleting a conversation', () => {
  it('stops its turn and takes its banner, lock and held message with it, and nothing else’s', () => {
    const store = useChatStore.getState();
    const a = store.createConversation();
    const b = store.createConversation();
    let stopped = false;
    store.setTurn(
      a,
      turn(a, {
        stop: () => {
          stopped = true;
        },
      }),
    );
    store.setTurn(b, turn(b));
    store.setBanner({ kind: 'error', text: 'a' }, a);
    store.setBanner({ kind: 'error', text: 'b' }, b);
    store.lockBudget(a, 'session');
    store.setHeldSend(a, { text: 'x', since: 1, retryAt: null, attempts: 0 });

    useChatStore.getState().deleteConversation(a);

    const state = useChatStore.getState();
    expect(stopped).toBe(true);
    expect(Object.keys(state.turns)).toEqual([b]);
    expect(Object.keys(state.banners)).toEqual([b]);
    expect(state.budgetLocked).toEqual({});
    expect(state.heldSends).toEqual({});
  });
});

describe('discarding an exchange', () => {
  it('removes the question and its unfinished answer, and un-titles an emptied conversation', () => {
    const store = useChatStore.getState();
    const id = store.createConversation();
    store.appendUserMessage(id, 'a question that gives the title');
    const mid = store.startAssistantMessage(id);

    store.discardExchange(id, mid);

    const conversation = useChatStore.getState().conversations[id];
    expect(conversation?.messages).toEqual([]);
    expect(conversation?.title).toBe('New conversation');
  });

  it('keeps what came before', () => {
    const store = useChatStore.getState();
    const id = store.createConversation();
    store.appendUserMessage(id, 'first');
    store.startAssistantMessage(id);
    store.appendUserMessage(id, 'second');
    const mid = store.startAssistantMessage(id);

    store.discardExchange(id, mid);

    const messages = useChatStore.getState().conversations[id]?.messages ?? [];
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });
});

describe('the artefact pane’s auto-open', () => {
  it('is disarmed per conversation: a close here does not silence a turn there, nor a turn there re-arm this', () => {
    const pane = useExhibitPane.getState();
    pane.turnStarted('a');
    pane.turnStarted('b');

    pane.close('a');
    expect(useExhibitPane.getState().autoOpen('sa', 'xb-1', 'a')).toBe(false);
    expect(useExhibitPane.getState().autoOpen('sb', 'xb-2', 'b')).toBe(true);

    // A turn starting in B does not re-arm A.
    useExhibitPane.getState().turnStarted('b');
    expect(useExhibitPane.getState().autoOpen('sa', 'xb-3', 'a')).toBe(false);
    useExhibitPane.getState().turnStarted('a');
    expect(useExhibitPane.getState().autoOpen('sa', 'xb-4', 'a')).toBe(true);
  });
});

describe('recovering after a reload', () => {
  const interrupted = (id: string, activity: number): void => {
    useChatStore.setState((s) => ({
      order: [...s.order, id],
      conversations: {
        ...s.conversations,
        [id]: {
          id,
          sessionId: id.repeat(32).slice(0, 32),
          title: id,
          createdAt: 0,
          updatedAt: activity,
          lastActivityAt: activity,
          messages: [
            { id: `${id}-q`, role: 'user', text: 'q', at: 0 },
            {
              id: `${id}-a`,
              role: 'assistant',
              at: 0,
              status: 'aborted',
              interruptedByReload: true,
              streamedText: '',
              finalText: null,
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
              error: null,
            },
          ],
          contextLost: false,
          sessionOrigin: 'local',
        },
      },
    }));
  };

  it('lists the interrupted conversations, the one on screen first and then the most recent', () => {
    interrupted('a', 10);
    interrupted('b', 30);
    interrupted('c', 20);
    expect(interruptedKey(useChatStore.getState())).toBe('b,c,a');
    expect(interruptedKey(useChatStore.getState(), 'a')).toBe('a,b,c');
  });

  it('is empty when nothing was cut off', () => {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().appendUserMessage(id, 'q');
    expect(interruptedKey(useChatStore.getState())).toBe('');
  });

  it('leaves room under the service’s stream cap for the turns about to be followed', () => {
    expect(eventStreamBudget(useChatStore.getState())).toBe(3);
    interrupted('a', 1);
    interrupted('b', 2);
    // Two reattaches take two of the five slots; three job streams still fit.
    expect(eventStreamBudget(useChatStore.getState())).toBe(3);
    interrupted('c', 3);
    interrupted('d', 4);
    expect(eventStreamBudget(useChatStore.getState())).toBe(1);
    useChatStore.setState({ jobStreamsThrottled: true });
    expect(eventStreamBudget(useChatStore.getState())).toBe(1);
  });
});

describe('the logger', () => {
  it('stamps a scoped entry with its own ids, whatever the module context says', () => {
    logger.setContext({ correlationId: 'other', sessionId: 'other-session' });
    const log = logger.scoped(() => ({ correlationId: 'mine', sessionId: 'my-session' }));

    log.error('test.scoped');

    const entry = logger.snapshot().findLast((e) => e.message === 'test.scoped');
    expect(entry).toMatchObject({ correlationId: 'mine', sessionId: 'my-session' });
  });
});
