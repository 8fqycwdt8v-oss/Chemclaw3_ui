/**
 * The shell stays off the per-token render path.
 *
 * `updateAssistant` replaces `state.conversations` on every animation-frame token flush — that is
 * the design, and `MessageList.tsx` documents the consequence: *"a parent that selects the whole
 * object re-renders at the same rate and drags its siblings — the header, the job feed, the
 * composer — with it."* The transcript took that advice. Three call sites above it did not, and
 * each read `s.conversations` whole: `SidebarBody` (for an ordered id list), `useJobStreams` (for a
 * watch key — and its component is `AppShell`, so this one re-rendered the top bar, the composer
 * and the entity rail too), and `JobFeed` (for one title string per card).
 *
 * zustand v5 has no implicit shallow compare, so each of those three subscriptions changed
 * identity ~60×/s for the whole of every answer. Measured before the fix, on the sidebar alone:
 * 2.8 ms per flush at one conversation and 50.5 ms at thirty — linear in a number the chemist
 * grows over time — and with `useJobStreams` stubbed out, twenty token flushes went from twenty
 * renders each of Sidebar/TopBar/Composer/EntityRail to zero.
 *
 * This file pins the property that fix rests on, at the level it actually holds: a token flush
 * must not change what any of the three projections *returns*. That is what makes zustand skip the
 * re-render, and unlike a render count it does not depend on how a test happens to mount the tree.
 * A future selector that widens back to the whole map fails here.
 */

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useShallow } from 'zustand/react/shallow';
import { useChatStore } from '../src/state/chatStore.ts';
import { visibleConversationIds } from '../src/state/search.ts';
import { eventStreamBudget, watchedSessionKey } from '../src/hooks/useJobStreams.ts';
import { composerLockFor, interruptedKey, runningTurnCount } from '../src/state/turns.ts';
import { attentionCount, statusKey } from '../src/state/conversationStatus.ts';
import { jobFeedTitles } from '../src/components/JobFeed.tsx';
import { sidebarLayoutKey } from '../src/state/sidebarLayout.ts';
import { boardModel } from '../src/state/activityBoard.ts';

const reset = (): void => {
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    turns: {},
    budgetLocked: {},
    accountLock: false,
    heldSends: {},
    banners: {},
    accountBanner: null,
    jobFeed: [],
  });
};

/** A conversation mid-answer, plus a few settled ones beside it. */
function seed(others = 4): { cid: string; mid: string } {
  for (let i = 0; i < others; i += 1) {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().appendUserMessage(id, `an earlier question ${i}`);
    useChatStore.getState().setSessionId(id, `s${i}`.padEnd(32, '0'));
  }
  const cid = useChatStore.getState().createConversation();
  useChatStore.getState().appendUserMessage(cid, 'the live question');
  useChatStore.getState().setSessionId(cid, 'live'.padEnd(32, '0'));
  const mid = useChatStore.getState().startAssistantMessage(cid);
  return { cid, mid };
}

beforeEach(reset);

describe('a token flush', () => {
  it('does not change the sidebar’s list of conversation ids', () => {
    const { cid, mid } = seed();
    const before = visibleConversationIds(useChatStore.getState(), '');

    useChatStore.getState().appendTokens(cid, mid, 'The p');
    const during = visibleConversationIds(useChatStore.getState(), '');
    useChatStore.getState().appendTokens(cid, mid, 'Ka is ');

    // Shallow-equal, which is what `useShallow` compares — the array is newly built each time and
    // that is fine; what must not change is its contents.
    expect(during).toEqual(before);
    expect(visibleConversationIds(useChatStore.getState(), '')).toEqual(before);
  });

  it('does not change the sidebar’s list while a search is active', () => {
    // The search path is the expensive one: it reads every message body in every conversation.
    const { cid, mid } = seed();
    const before = visibleConversationIds(useChatStore.getState(), 'earlier');

    useChatStore.getState().appendTokens(cid, mid, 'more text that does not match');

    expect(visibleConversationIds(useChatStore.getState(), 'earlier')).toEqual(before);
  });

  it('lets a streamed answer become findable once it says the word', () => {
    // The complement of the test above, and the reason the cache is keyed on the conversation
    // object rather than on its id: a cache that never invalidated would make the search blind to
    // everything said after the conversation was first scanned.
    const { cid, mid } = seed();
    expect(visibleConversationIds(useChatStore.getState(), 'palladacycle')).toEqual([]);

    useChatStore.getState().appendTokens(cid, mid, 'Use the palladacycle precatalyst.');

    expect(visibleConversationIds(useChatStore.getState(), 'palladacycle')).toEqual([cid]);
  });

  it('does not change the set of sessions the job stream watches', () => {
    // The projection rather than the hook: the hook opens sockets, and what is being pinned is
    // that the key its effect is keyed on — and, since `AppShell` is the component that calls it,
    // the key the whole shell's render rate depends on — holds still through a flush.
    const { cid, mid } = seed();
    const before = watchedSessionKey(useChatStore.getState());
    expect(before).not.toBe('');

    useChatStore.getState().appendTokens(cid, mid, 'tokens');

    expect(watchedSessionKey(useChatStore.getState())).toBe(before);
  });

  it('does not change the titles the job feed reads', () => {
    const { cid, mid } = seed();
    // `jobFeedTitles` is imported rather than retyped here, and that is load-bearing: this arm
    // used to inline its own copy of the projection, so a `JobFeed` widened back to
    // `s.conversations` would have gone on passing against a selector the panel no longer uses.
    // The other two arms in this file import the real thing; this one was the exception.
    const { result, rerender } = renderHook(() => useChatStore(useShallow(jobFeedTitles)));
    const before = result.current;

    useChatStore.getState().appendTokens(cid, mid, 'tokens that are not a title');
    rerender();

    // Identity, not equality: `useShallow` must have handed back the *same* object, which is what
    // stops React re-rendering the feed and every card in it.
    expect(result.current).toBe(before);
    expect(jobFeedTitles(useChatStore.getState())).toEqual(before);
  });

  it('and the job feed reads nothing wider than that', () => {
    // The half an extracted projection cannot prove by itself. Importing `jobFeedTitles` pins what
    // the function returns; it says nothing about whether `JobFeed` still calls it, so a panel
    // that grew a second `useChatStore((s) => s.conversations)` beside it would be back on the
    // per-token path with every assertion above still green. `s.conversations` may appear in this
    // module exactly once — inside the projection itself.
    const source = readFileSync('src/components/JobFeed.tsx', 'utf8');
    // Comments stripped first — the prose above `jobFeedTitles` names the thing it is warning
    // about, and counting that would make the assertion depend on how the warning is worded.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
    expect(code.match(/s\.conversations/g) ?? []).toHaveLength(1);
  });

  it('does not change the turn, lock, resume or stream-budget projections', () => {
    // The per-conversation turn, lock, resume and stream-budget selectors. Each is read by a
    // component that must not render per token (`Composer`, `AppShell`'s hooks) and returns a
    // primitive, so equality here is what makes zustand skip the render.
    const { cid, mid } = seed();
    const read = () => [
      runningTurnCount(useChatStore.getState()),
      composerLockFor(useChatStore.getState(), cid),
      interruptedKey(useChatStore.getState(), cid),
      eventStreamBudget(useChatStore.getState()),
      watchedSessionKey(useChatStore.getState()),
      statusKey(useChatStore.getState(), cid, true),
      statusKey(useChatStore.getState(), cid, false),
      attentionCount(useChatStore.getState(), true),
      // The activity board's cards, as the one string it renders.
      JSON.stringify(boardModel(useChatStore.getState(), null, null, 0)),
      // The sidebar's strip, groups, aggregates and running count, as the one string it renders.
      sidebarLayoutKey(useChatStore.getState(), '', true, null),
      sidebarLayoutKey(useChatStore.getState(), '', false, [
        { id: 'p1', name: 'Suzuki', color: 'sky', archived: false },
      ]),
    ];
    const before = read();

    useChatStore.getState().appendTokens(cid, mid, 'tokens');
    useChatStore.getState().appendTokens(cid, mid, 'more tokens');

    expect(read()).toEqual(before);
    expect(typeof before[0]).toBe('number');
    expect(typeof before[2]).toBe('string');
  });

  it('keeps the sidebar order while two answers stream into different conversations', () => {
    const first = seed(1);
    const second = seed(1);
    const before = visibleConversationIds(useChatStore.getState(), '');

    for (let i = 0; i < 10; i += 1) {
      const target = i % 2 === 0 ? first : second;
      useChatStore.getState().appendTokens(target.cid, target.mid, 'flush');
      expect(visibleConversationIds(useChatStore.getState(), '')).toEqual(before);
    }
  });
});
