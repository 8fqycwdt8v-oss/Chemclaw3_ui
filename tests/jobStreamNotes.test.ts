/**
 * What one tab accepts from another over the election's channel: a note is applied to the store as
 * sent, so its shape is checked, and a tab of another account is not a peer at all.
 */

import { describe, expect, it } from 'vitest';
import { CHANNEL, LOCK, isNote, scopedName } from '../src/state/jobStreamLeader.ts';

const done = { type: 'job_completed', job_id: 'j1', session_id: 's', summary: {} };

describe('a note from another tab', () => {
  it.each([
    [{ kind: 'job', event: done, sessionId: 's' }],
    [{ kind: 'job', event: done, sessionId: 's', backlog: true, seq: '3', relaunch: true }],
    [{ kind: 'job', event: { ...done, type: 'job_failed', reason: 'x' }, sessionId: 's' }],
    [{ kind: 'job_started', jobId: 'j1', sessionId: 's', seq: '4' }],
    [{ kind: 'awaiting', event: { type: 'awaiting_answer', request_id: 'r', state: 'waiting' } }],
    [{ kind: 'exhibit', sessionId: 's' }],
    [{ kind: 'health', failing: ['*'], throttled: false }],
  ])('is accepted when it has its kind’s shape: %j', (note) => {
    expect(isNote(note)).toBe(true);
  });

  it.each([
    [null],
    ['job'],
    [{}],
    [{ kind: 'unknown' }],
    [{ kind: '__proto__' }],
    [{ kind: 'job' }],
    [{ kind: 'job', event: { type: 'job_started', job_id: 'j' }, sessionId: 's' }],
    [{ kind: 'job', event: { ...done, job_id: 7 }, sessionId: 's' }],
    [{ kind: 'job', event: done, sessionId: 5 }],
    [{ kind: 'job', event: done, sessionId: 's', seq: 3 }],
    [{ kind: 'job', event: done, sessionId: 's', backlog: 'yes' }],
    [{ kind: 'job_started', jobId: 1, sessionId: 's' }],
    [{ kind: 'awaiting', event: { type: 'awaiting_answer', request_id: 1, state: 'waiting' } }],
    [{ kind: 'awaiting', event: 'r' }],
    [{ kind: 'exhibit', sessionId: ['s'] }],
    [{ kind: 'health', failing: 'all', throttled: false }],
    [{ kind: 'health', failing: [1], throttled: false }],
    [{ kind: 'health', failing: [], throttled: 'no' }],
  ])('is refused when it does not: %j', (note) => {
    expect(isNote(note)).toBe(false);
  });
});

describe('the channel and the lock of an account', () => {
  it('differ from another account’s, and from the signed-out tab’s', () => {
    expect(scopedName(CHANNEL, 'oid-a')).not.toBe(scopedName(CHANNEL, 'oid-b'));
    expect(scopedName(LOCK, 'oid-a')).not.toBe(scopedName(LOCK, 'oid-b'));
    expect(scopedName(CHANNEL, 'oid-a')).not.toBe(scopedName(CHANNEL, null));
    expect(scopedName(CHANNEL, null)).toBe(scopedName(CHANNEL, undefined));
  });

  it('keeps an id that is not a plain word one name', () => {
    expect(scopedName(LOCK, 'a/b c')).toBe(`${LOCK}.a%2Fb%20c`);
  });
});
