/**
 * Signing out leaves nothing of the account in this browser: the conversations, and the notices the
 * bell and its list keep for the account.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBffAuth } from '../src/auth/bffAuth.ts';
import { useToasts } from '../src/state/toasts.ts';
import { stubFetch } from './helpers.ts';

let restore: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
});
afterEach(() => {
  restore?.();
  restore = null;
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('signing out of a signed-in session', () => {
  it('forgets the account’s kept notices, in every slot, and not only on Reset', async () => {
    restore = stubFetch((url) =>
      url.endsWith('/auth/logout')
        ? new Response(JSON.stringify({ endSessionUrl: null }), {
            headers: { 'content-type': 'application/json' },
          })
        : new Response(
            JSON.stringify({
              authenticated: true,
              account: { id: 'oid-9', username: 'a@b.c', name: 'A', roles: [] },
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
    ).restore;
    const auth = await createBffAuth();
    useToasts.getState().hydrate('oid-9');
    useToasts.getState().push({
      id: 'n1',
      tone: 'ok',
      kind: 'answer',
      title: 'Answer ready',
      body: 'x',
      conversationId: 'c1',
    });
    expect(localStorage.getItem('chemclaw3.notices.v1.oid-9')).not.toBeNull();

    await auth.logout();

    expect(localStorage.getItem('chemclaw3.notices.v1.oid-9')).toBeNull();
    expect(useToasts.getState().history).toEqual([]);
  });
});
