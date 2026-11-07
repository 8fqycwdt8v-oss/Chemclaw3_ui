/**
 * What one account's session learned about the service must not carry to the next sign-in.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchProjects, markProjectsAbsent } from '../src/api/projects.ts';
import '../src/state/projects.ts';
import { forgetLocalHistory } from '../src/state/chatStore.ts';
import { markUserStreamAbsent, userStreamAbsent } from '../src/state/userStream.ts';

afterEach(() => vi.unstubAllGlobals());

describe('forgetting local history', () => {
  it('forgets that the user stream and the projects route were found missing', async () => {
    markUserStreamAbsent();
    markProjectsAbsent();
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 404 })));
    vi.stubGlobal('fetch', fetchMock);

    forgetLocalHistory();

    expect(userStreamAbsent()).toBe(false);
    await fetchProjects(() => Promise.resolve(null));
    expect(fetchMock).toHaveBeenCalled();
  });
});
