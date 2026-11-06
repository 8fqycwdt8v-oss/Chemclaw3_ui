/**
 * What a token costs the status layer. Every surface that sorts conversations by what they ask of
 * the person reads the same remembered status, so a flush that changes one conversation works out
 * one status, not one per conversation per surface.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import {
  attentionKey,
  idsInLane,
  laneCountsKey,
  statusComputations,
  statusKey,
} from '../src/state/conversationStatus.ts';
import { sidebarLayoutKey } from '../src/state/sidebarLayout.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';

const SESSION = (n: number): string => `s${n}`.padEnd(32, '0');

function seed(count: number, streaming: number): { live: [string, string][] } {
  useChatStore.setState({
    conversations: {},
    order: [],
    activeId: null,
    screenId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
  });
  const live: [string, string][] = [];
  for (let i = 0; i < count; i += 1) {
    const id = useChatStore.getState().createConversation();
    useChatStore.getState().appendUserMessage(id, `question ${i}`);
    useChatStore.getState().setSessionId(id, SESSION(i));
    if (i < streaming) live.push([id, useChatStore.getState().startAssistantMessage(id)]);
  }
  return { live };
}

/** Every reading the shell makes of the statuses on one store change. */
function readEverything(): void {
  const s = useChatStore.getState();
  laneCountsKey(s, true);
  attentionKey(s, true);
  sidebarLayoutKey(s, '', true, null);
  idsInLane(s, 'running', true);
  for (const id of s.order) statusKey(s, id, true);
}

beforeEach(() => useKnownJobs.getState().clear());

describe('a token flush', () => {
  it('works out at most two statuses, however many conversations there are', () => {
    const { live } = seed(30, 4);
    readEverything();
    const [id, message] = live[0] as [string, string];

    const before = statusComputations();
    useChatStore.getState().appendTokens(id, message, 'The pKa is ');
    readEverything();

    expect(statusComputations() - before).toBeLessThanOrEqual(2);
  });

  it('works out the others again when something they all read changes', () => {
    seed(10, 0);
    readEverything();
    const before = statusComputations();
    useChatStore.setState((s) => ({ jobFeed: [...s.jobFeed] }));
    readEverything();
    expect(statusComputations() - before).toBe(10);
  });

  it('stays cheap with thousands of known runs', () => {
    const { live } = seed(30, 4);
    const jobs: Record<string, { jobId: string; sessionId: string; startedAt: number }> =
      Object.create(null) as never;
    for (let i = 0; i < 4_000; i += 1) {
      jobs[`j${i}\u0000${SESSION(i % 30)}`] = {
        jobId: `j${i}`,
        sessionId: SESSION(i % 30),
        startedAt: 1_000 + i,
      };
    }
    useKnownJobs.setState({ jobs, revision: 1 });
    readEverything();
    const [id, message] = live[0] as [string, string];

    const runs = 40;
    const t0 = performance.now();
    for (let i = 0; i < runs; i += 1) {
      useChatStore.getState().appendTokens(id, message, 'x');
      readEverything();
    }
    const perWrite = (performance.now() - t0) / runs;

    // Unmemoised this was 80 ms a write; the bound leaves room for a slow machine.
    expect(perWrite).toBeLessThan(15);
  });
});
