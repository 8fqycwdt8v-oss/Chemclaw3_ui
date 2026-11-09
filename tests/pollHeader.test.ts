/**
 * A read the page repeats on a timer says so, so the BFF does not take it for the person being
 * there; a read the person asked for does not.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { api } from '../src/api/client.ts';
import { POLL_HEADER } from '../shared/auth.ts';
import { stubFetch } from './helpers.ts';

const SID = 'a'.repeat(32);
let restore: (() => void) | null = null;
afterEach(() => restore?.());

const headersOfNext = async (call: () => Promise<unknown>): Promise<Headers> => {
  let seen = new Headers();
  restore = stubFetch((_url, init) => {
    seen = new Headers(init?.headers);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }).restore;
  await call();
  return seen;
};

describe('the poll marker', () => {
  it('is sent by a timed read of a queue or a run, and only then', async () => {
    const auth = () => Promise.resolve(null);
    expect(
      (await headersOfNext(() => api.getQueue(SID, auth, { poll: true }))).get(POLL_HEADER),
    ).toBe('1');
    expect((await headersOfNext(() => api.getQueue(SID, auth))).get(POLL_HEADER)).toBeNull();
    expect(
      (await headersOfNext(() => api.getJob('j1', auth, SID, { poll: true }))).get(POLL_HEADER),
    ).toBe('1');
    expect((await headersOfNext(() => api.getJob('j1', auth, SID))).get(POLL_HEADER)).toBeNull();
  });
});
