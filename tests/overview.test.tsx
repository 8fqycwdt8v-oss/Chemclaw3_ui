/** The overview screen: its filters and their counts, the shared list, and the ask box. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { Overview } from '../src/components/Overview.tsx';
import { useChatStore } from '../src/state/chatStore.ts';
import { resetProjects } from '../src/state/projects.ts';
import { resetActivityProbe } from '../src/api/activity.ts';
import { useActivitySnapshot } from '../src/state/activitySync.ts';
import { useKnownJobs } from '../src/state/knownJobs.ts';
import { usePlanDecisions } from '../src/state/planDecisions.ts';
import type { Conversation } from '../src/state/types.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = {
    auth: {
      getAccessToken: async () => 'token',
      mode: 'dev',
      account: { id: 'me', name: 'Mara K' },
    },
    ready: true,
  };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const now = Date.now();

const conv = (id: string, title: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'server',
  title,
  createdAt: 0,
  updatedAt: now,
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [],
  contextLost: false,
  ...over,
});

const seed = (list: Conversation[]): void => {
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: null,
    turns: {},
    heldSends: {},
    jobFeed: [],
    drafts: {},
  });
};

const show = (): void => {
  render(
    <MemoryRouter initialEntries={['/overview']}>
      <Routes>
        <Route path="/overview" element={<Overview />} />
        <Route path="/c/:id" element={<p>conversation page</p>} />
      </Routes>
    </MemoryRouter>,
  );
};

beforeEach(() => {
  cleanup();
  resetProjects();
  resetActivityProbe();
  useActivitySnapshot.setState({ result: null, at: 0 });
  useKnownJobs.getState().clear();
  usePlanDecisions.getState().reset();
  seed([
    conv('a', 'Amide coupling'),
    conv('b', 'Shared screen', { membership: { owner: 'anna' } }),
  ]);
});
afterEach(cleanup);

describe('overview', () => {
  it('greets by first name and counts each filter', () => {
    show();
    expect(screen.getByText(/, Mara\.$/)).toBeTruthy();
    const chips = screen.getByRole('group', { name: 'Show conversations' });
    expect(within(chips).getByRole('button', { name: /^All\s*2$/ })).toBeTruthy();
    expect(within(chips).getByRole('button', { name: /^Mine\s*1$/ })).toBeTruthy();
    expect(within(chips).getByRole('button', { name: /^Shared with me\s*1$/ })).toBeTruthy();
  });

  it('narrows the list by a chip and says what the counts cover', () => {
    show();
    const chips = screen.getByRole('group', { name: 'Show conversations' });
    fireEvent.click(within(chips).getByRole('button', { name: /^Shared with me/ }));
    const list = screen.getByRole('region', { name: 'Conversations' });
    expect(within(list).queryByText('Amide coupling')).toBeNull();
    expect(within(list).getByText('Shared screen')).toBeTruthy();
    expect(within(list).getByText(/from anna/)).toBeTruthy();
    expect(screen.getByText(/this browser has loaded/)).toBeTruthy();
    fireEvent.click(within(chips).getByRole('button', { name: /^Archived/ }));
    expect(screen.getByText(/archived projects this browser has already loaded/)).toBeTruthy();
  });

  it('filters by text', () => {
    show();
    fireEvent.change(screen.getByLabelText('Filter conversations by title or project'), {
      target: { value: 'amide' },
    });
    const list = screen.getByRole('region', { name: 'Conversations' });
    expect(within(list).getByText('Amide coupling')).toBeTruthy();
    expect(within(list).queryByText('Shared screen')).toBeNull();
  });

  it('starts a conversation with the text left in its message box, not sent', () => {
    show();
    fireEvent.change(screen.getByLabelText('Ask a new question'), {
      target: { value: 'What worked for step 4?' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Start/ }));
    expect(screen.getByText('conversation page')).toBeTruthy();
    const state = useChatStore.getState();
    const id = state.activeId as string;
    expect(state.drafts[id]).toBe('What worked for step 4?');
    expect(state.conversations[id]?.messages).toEqual([]);
  });
});
