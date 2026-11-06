/**
 * A tab that takes over the job streams also asks the account what it is running, so work started
 * in another tab or on another device is counted from the first moment.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

const refreshActivity = vi.fn(() => Promise.resolve({ state: 'absent' as const }));
vi.mock('../src/state/activitySync.ts', () => ({
  refreshActivity,
  setActivityShare: () => undefined,
  adoptSharedActivity: () => undefined,
}));
vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({
    auth: { getAccessToken: async () => null, mode: 'dev' },
    ready: true,
    revision: 0,
    refresh: () => {},
  }),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('taking over the job streams', () => {
  it('reads the activity snapshot once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
    );
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { useJobStreams } = await import('../src/hooks/useJobStreams.ts');
    const { unmount } = renderHook(() => useJobStreams());
    await vi.waitFor(() => expect(refreshActivity).toHaveBeenCalled());
    const calls = refreshActivity.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300);
    expect(refreshActivity.mock.calls.length).toBe(calls);
    unmount();
  });
});
