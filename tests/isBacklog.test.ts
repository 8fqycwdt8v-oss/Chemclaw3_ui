/**
 * Whether an ending was already behind the person when it was found: dated at or before the last
 * time they looked at the conversation. The boundary is inclusive: an ending in the same
 * millisecond as the look was seen by that look.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import { isBacklog } from '../src/state/jobReconcile.ts';
import { useActivitySnapshot } from '../src/state/knownJobs.ts';

const SID = 'a'.repeat(32);
const VIEWED = 1_000_000;

beforeEach(() => {
  useActivitySnapshot.setState({ result: null, at: 0 });
  const id = useChatStore.getState().createConversation();
  useChatStore.getState().setSessionId(id, SID);
  useChatStore.setState((s) => ({
    conversations: { ...s.conversations, [id]: { ...s.conversations[id]!, lastViewedAt: VIEWED } },
  }));
});

const job = (endedAt?: number | null) => ({ jobId: 'j1', sessionId: SID, startedAt: 1, endedAt });

describe('isBacklog', () => {
  it('counts an ending at the moment of the look as already seen, and one a millisecond later as news', () => {
    expect(isBacklog(job(VIEWED))).toBe(true);
    expect(isBacklog(job(VIEWED - 1))).toBe(true);
    expect(isBacklog(job(VIEWED + 1))).toBe(false);
  });

  it('reads the date from the snapshot when the job carries none, and is news without any date', () => {
    expect(isBacklog(job())).toBe(false);
    useActivitySnapshot.setState({
      at: 1,
      result: {
        state: 'ok',
        activity: {
          sessions: [],
          generatedAt: null,
          jobs: [
            {
              jobId: 'j1',
              sessionId: SID,
              kind: 'calc',
              planStep: null,
              startedAt: 1,
              running: false,
              endedAt: VIEWED - 5,
            },
          ],
        },
      },
    });
    expect(isBacklog(job())).toBe(true);
  });

  it('is news for a conversation this browser does not hold', () => {
    expect(isBacklog({ jobId: 'j1', sessionId: 'b'.repeat(32), startedAt: 1, endedAt: 5 })).toBe(
      false,
    );
  });
});
