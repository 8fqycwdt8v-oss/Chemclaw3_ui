/**
 * What happens to state that was written by an older build.
 *
 * The storage key is frozen (`chemclaw3.chat.v2`) precisely so this path carries the weight
 * instead: bumping the key again would be a silent wipe of everyone's local history. So a
 * migration that quietly drops a field, or invents one, is unrecoverable for the person it
 * happens to — and it only ever shows up on a real machine, after shipping.
 */

import { describe, expect, it } from 'vitest';
import { migratePersisted } from '../src/state/chatStore.ts';
import { conversationStatus } from '../src/state/conversationStatus.ts';
import type { Conversation } from '../src/state/types.ts';

/** A conversation as v2 wrote it: no `sessionOrigin`, because the field did not exist. */
const v2Conversation = (id: string, extra: Record<string, unknown> = {}): Conversation =>
  ({
    id,
    sessionId: null,
    title: 'Ligand screen',
    createdAt: 1,
    updatedAt: 2,
    messages: [],
    contextLost: false,
    ...extra,
  }) as unknown as Conversation;

const v2State = (extra: Record<string, unknown> = {}) => ({
  conversations: { a: v2Conversation('a') },
  order: ['a'],
  activeId: 'a',
  ...extra,
});

describe('migratePersisted', () => {
  it('gives a v2 conversation an empty feed rather than inventing completions', () => {
    const next = migratePersisted(v2State(), 2);

    expect(next.jobFeed).toEqual([]);
    expect(next.notifyOnJobComplete).toBe(false);
    // And it did not lose the conversation on the way.
    expect(next.order).toEqual(['a']);
  });

  it('keeps a feed that is already there', () => {
    const item = {
      event: { type: 'job_completed' as const, job_id: 'qm-1', summary: {} },
      sessionId: 'a'.repeat(32),
      conversationId: 'a',
      receivedAt: 1700000000000,
      seen: true,
      dismissed: false,
    };
    const next = migratePersisted(v2State({ jobFeed: [item] }), 2);
    expect(next.jobFeed).toEqual([item]);
  });

  it("defaults sessionOrigin to 'local'", () => {
    // 'server' would send the transcript rehydrate off to GET /messages for a conversation that
    // never had a remote copy — a wasted round-trip, and a warn banner if it fails.
    const next = migratePersisted(v2State(), 2);
    expect(next.conversations.a?.sessionOrigin).toBe('local');
  });

  it('does not overwrite a sessionOrigin that is already recorded', () => {
    const state = v2State({
      conversations: { a: v2Conversation('a', { sessionOrigin: 'server' }) },
    });
    expect(migratePersisted(state, 2).conversations.a?.sessionOrigin).toBe('server');
  });

  it('applies every step a v1 payload has missed, not just the first', () => {
    // The shape this replaced returned early at v2 and so ran no step at all for a v1 payload
    // once v3 existed: the mid-stream repair happened, the feed did not.
    const state = {
      conversations: {
        a: v2Conversation('a', {
          messages: [{ id: 'm1', role: 'assistant', at: 1, status: 'streaming', trace: [] }],
        }),
      },
      order: ['a'],
      activeId: 'a',
    };
    const next = migratePersisted(state, 1);

    const message = next.conversations.a?.messages[0];
    expect(message?.role === 'assistant' && message.status).toBe('aborted');
    expect(next.jobFeed).toEqual([]);
    expect(next.conversations.a?.sessionOrigin).toBe('local');
  });

  it('falls back to a clean slate rather than guessing at unreadable state', () => {
    expect(migratePersisted(undefined, 1).order).toEqual([]);
    expect(migratePersisted({ conversations: {} }, 2).conversations).toEqual({});
  });

  it('adds the read marker and the sort key to every conversation from the last write', () => {
    // Defaulted to the conversation's own `updatedAt`: nothing reads as unread after the upgrade,
    // and the sidebar keeps the order it had.
    const next = migratePersisted(
      v2State({
        conversations: {
          a: v2Conversation('a', { sessionOrigin: 'local', updatedAt: 500 }),
          b: v2Conversation('b', { sessionOrigin: 'local', updatedAt: 900 }),
        },
        order: ['a', 'b'],
      }),
      3,
    );

    expect(next.conversations.a).toMatchObject({ lastViewedAt: 500, lastActivityAt: 500 });
    expect(next.conversations.b).toMatchObject({ lastViewedAt: 900, lastActivityAt: 900 });
  });

  it('keeps a marker that is already there', () => {
    const next = migratePersisted(
      v2State({
        conversations: {
          a: v2Conversation('a', { updatedAt: 500, lastViewedAt: 800, lastActivityAt: 700 }),
        },
      }),
      3,
    );
    expect(next.conversations.a).toMatchObject({ lastViewedAt: 800, lastActivityAt: 700 });
  });

  it('runs every step from v1 to the current version', () => {
    const next = migratePersisted(
      {
        conversations: { a: v2Conversation('a', { updatedAt: 40 }) },
        order: ['a'],
        activeId: 'a',
      },
      1,
    );
    expect(next.conversations.a).toMatchObject({
      sessionOrigin: 'local',
      lastViewedAt: 40,
      lastActivityAt: 40,
    });
  });

  it('leaves nothing the person had already seen reading as news after the upgrade', () => {
    // An answer ends a moment after the write that stamps `updatedAt`, and a run's card arrives
    // after both: neither may read as unread, or every upgraded user opens to a count.
    const answer = {
      id: 'm1',
      role: 'assistant' as const,
      at: 1,
      status: 'done' as const,
      endedAt: 501,
      streamedText: '',
      finalText: 'An answer.',
      trace: [],
    };
    const card = {
      event: { type: 'job_completed' as const, job_id: 'j1', summary: {} },
      sessionId: 'a'.repeat(32),
      conversationId: 'a',
      receivedAt: 900,
      seen: true,
      dismissed: false,
    };
    const next = migratePersisted(
      v2State({
        conversations: {
          a: v2Conversation('a', {
            sessionOrigin: 'local',
            updatedAt: 500,
            messages: [{ id: 'u1', role: 'user', text: 'q', at: 1 }, answer],
          }),
        },
        jobFeed: [card],
      }),
      3,
    );

    const conversation = next.conversations.a as Conversation;
    expect(conversation.lastViewedAt).toBe(900);
    const status = conversationStatus(conversation, {
      turn: undefined,
      held: undefined,
      jobFeed: next.jobFeed,
      viewing: false,
    });
    expect(status.state).toBe('idle');
  });

  it('still writes schema 3, so a rollback to an older bundle keeps the history', async () => {
    const { useChatStore } = await import('../src/state/chatStore.ts');
    expect(useChatStore.persist.getOptions().version).toBe(3);
  });

  it('adds the read-state fields to a schema-3 save written without them', () => {
    const next = migratePersisted(v2State({ conversations: { a: v2Conversation('a') } }), 3);
    expect(next.conversations.a).toMatchObject({ lastViewedAt: 2, lastActivityAt: 2 });
  });

  it('gives a save written before the read-state fields existed its read marks on a real load', async () => {
    // `migrate` is skipped when the stored version is the current one, so this goes through
    // `rehydrate`, which is the path a returning reader's browser takes. The answer ended after the
    // conversation's last edit stamp, which without a mark would read as news.
    const { useChatStore, chatStorageKey } = await import('../src/state/chatStore.ts');
    const conversation = v2Conversation('a', {
      sessionOrigin: 'local',
      updatedAt: 500,
      messages: [
        { id: 'u1', role: 'user', text: 'q', at: 1 },
        {
          id: 'a1',
          role: 'assistant',
          at: 2,
          status: 'done',
          streamedText: '',
          finalText: 'Answer.',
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
          endedAt: 900,
          error: null,
        },
      ],
    });
    localStorage.setItem(
      chatStorageKey(null),
      JSON.stringify({
        version: 3,
        state: { conversations: { a: conversation }, order: ['a'], activeId: 'a' },
      }),
    );
    await useChatStore.persist.rehydrate();

    const loaded = useChatStore.getState().conversations.a as Conversation;
    expect(loaded.lastViewedAt).toBe(900);
    expect(
      conversationStatus(loaded, {
        turn: undefined,
        held: undefined,
        jobFeed: [],
        viewing: false,
      }).state,
    ).toBe('idle');
    localStorage.removeItem(chatStorageKey(null));
  });
});
