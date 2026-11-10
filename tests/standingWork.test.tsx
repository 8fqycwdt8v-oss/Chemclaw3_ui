/**
 * The page's standing work (job streams, the tracker, notifications) is mounted once around every
 * screen, so moving between a conversation and a panel restarts none of it; the router's handle
 * for notification clicks outlives every screen; and the store knows which conversation the route
 * actually shows.
 */

import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const standing = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock('../src/auth/AuthContext.tsx', () => ({
  useAuth: () => ({ auth: {}, ready: true, settled: true, refresh: () => undefined }),
}));
vi.mock('../src/App.tsx', () => ({
  useStandingWork: () => {
    useEffect(() => {
      standing.mounts += 1;
      return () => {
        standing.unmounts += 1;
      };
    }, []);
  },
  AppShell: ({
    conversationId,
    children,
  }: {
    conversationId?: string;
    children?: React.ReactNode;
  }) => <div data-testid="shell">{children ?? `conversation ${conversationId}`}</div>,
}));
vi.mock('../src/components/ActivityBoard.tsx', () => ({ ActivityBoard: () => <p>board</p> }));

const { useChatStore } = await import('../src/state/chatStore.ts');
const { AppRoutes } = await import('../src/routes.tsx');
const { openPath } = await import('../src/lib/navigateRef.ts');

let navigateTo: ((to: string) => void) | null = null;
function Capture(): null {
  // Reaches the router the same way the app's notification handler does.
  navigateTo = openPath;
  return null;
}

beforeEach(() => {
  standing.mounts = 0;
  standing.unmounts = 0;
  useChatStore.setState({ conversations: {}, order: [], activeId: null, screenId: null });
});
afterEach(() => cleanup());

describe('moving between a conversation and a panel', () => {
  it('keeps the standing work mounted, and screenId follows the route', async () => {
    const id = useChatStore.getState().createConversation();
    render(
      <MemoryRouter initialEntries={[`/c/${id}`]}>
        <Capture />
        <AppRoutes />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('shell').textContent).toBe(`conversation ${id}`);
    expect(useChatStore.getState().screenId).toBe(id);

    await act(async () => navigateTo?.('/activity'));
    await screen.findByText('board');
    // The panel is in front: the last conversation opened is not.
    expect(useChatStore.getState().screenId).toBeNull();
    expect(useChatStore.getState().activeId).toBe(id);

    await act(async () => navigateTo?.(`/c/${id}`));
    expect(useChatStore.getState().screenId).toBe(id);
    expect(standing.mounts).toBe(1);
    expect(standing.unmounts).toBe(0);
  });

  it('keeps a notification click on the router, not a page load, across the move', async () => {
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, assign } as Location);
    const id = useChatStore.getState().createConversation();
    render(
      <MemoryRouter initialEntries={['/activity']}>
        <Capture />
        <AppRoutes />
      </MemoryRouter>,
    );
    await act(async () => navigateTo?.(`/c/${id}`));
    expect(screen.getByTestId('shell').textContent).toBe(`conversation ${id}`);
    expect(assign).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
