/**
 * Closing the quick switcher puts focus back where it was, finds the matched letters, and offers a
 * project as a place to go.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { QuickSwitcher } from '../src/components/QuickSwitcher.tsx';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { resetProjects, useProjects } from '../src/state/projects.ts';
import { matchRanges } from '../src/state/switcher.ts';
import type { Conversation } from '../src/state/types.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const Where = (): React.JSX.Element => <p data-testid="where">{useLocation().pathname}</p>;

const make = (title: string, over: Partial<Conversation> = {}): Conversation => ({
  ...newConversation(),
  title,
  sessionId: title.toLowerCase().padEnd(32, '0'),
  lastViewedAt: Date.now(),
  ...over,
});

beforeEach(() => {
  cleanup();
  resetProjects();
  const alpha = make('Ligand screen', { projectId: 'p1' });
  useChatStore.setState({
    conversations: { [alpha.id]: alpha },
    order: [alpha.id],
    activeId: alpha.id,
    turns: {},
    heldSends: {},
    jobFeed: [],
  });
});
afterEach(cleanup);

/** The page as it is when the switcher opens: a composer, and a button that asked for it. */
function Page({
  opener,
  onOpenChange,
}: {
  opener: 'composer' | 'button';
  onOpenChange: () => void;
}) {
  return (
    <MemoryRouter initialEntries={['/c/start']}>
      <textarea id="composer-input" aria-label="Message" />
      <button type="button" id="search-button">
        Switch conversation
      </button>
      <QuickSwitcher open onOpenChange={onOpenChange} key={opener} />
      <Where />
    </MemoryRouter>
  );
}

describe('closing the switcher', () => {
  it.each([['button'], ['composer']] as const)(
    'puts focus back on the %s that opened it, not on the body',
    async (opener) => {
      const target = document.createElement(opener === 'button' ? 'button' : 'textarea');
      target.id = `outside-${opener}`;
      document.body.append(target);
      target.focus();
      expect(document.activeElement).toBe(target);

      const onOpenChange = vi.fn();
      const view = render(<Page opener={opener} onOpenChange={onOpenChange} />);
      expect(document.activeElement).toBe(screen.getByRole('combobox'));

      fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
      expect(onOpenChange).toHaveBeenCalledWith(false);
      // The parent closes it: render again with it shut.
      view.rerender(
        <MemoryRouter initialEntries={['/c/start']}>
          <textarea id="composer-input" aria-label="Message" />
          <QuickSwitcher open={false} onOpenChange={onOpenChange} key={opener} />
        </MemoryRouter>,
      );
      await waitFor(() => expect(document.activeElement).toBe(target));
      target.remove();
    },
  );

  it('falls back to the composer when what opened it is gone', async () => {
    const gone = document.createElement('button');
    document.body.append(gone);
    gone.focus();
    const onOpenChange = vi.fn();
    const view = render(<Page opener="button" onOpenChange={onOpenChange} />);
    gone.remove();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    view.rerender(
      <MemoryRouter initialEntries={['/c/start']}>
        <textarea id="composer-input" aria-label="Message" />
        <QuickSwitcher open={false} onOpenChange={onOpenChange} key="button" />
      </MemoryRouter>,
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById('composer-input')),
    );
  });
});

describe('what the typed words hit', () => {
  it('marks the stretch a word matched, or the letters a loose match used', () => {
    expect(matchRanges(['lig'], 'Ligand screen')).toEqual([[0, 3]]);
    expect(matchRanges(['lgs'], 'Ligand screen')).toEqual([
      [0, 1],
      [2, 3],
      [7, 8],
    ]);
    expect(matchRanges(['zzz'], 'Ligand screen')).toEqual([]);
  });

  it('shows the match in the row', () => {
    render(
      <MemoryRouter>
        <QuickSwitcher open onOpenChange={() => undefined} />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'lig' } });
    const marked = document.querySelector('mark');
    expect(marked?.textContent).toBe('Lig');
  });
});

describe('Go to project', () => {
  it('opens the project’s most pressing conversation, and starts one in an empty project', async () => {
    useProjects.setState({
      status: 'ready',
      projects: [
        { id: 'p1', name: 'Suzuki coupling', color: 'teal', archived: false },
        { id: 'p2', name: 'Suzuki scale-up', color: 'rose', archived: false },
      ],
    });
    render(
      <MemoryRouter initialEntries={['/c/start']}>
        <QuickSwitcher open onOpenChange={() => undefined} />
        <Where />
      </MemoryRouter>,
    );
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'suzuki' } });
    const options = screen.getAllByRole('option').map((o) => o.textContent ?? '');
    expect(options.some((t) => t.includes('Go to project Suzuki coupling'))).toBe(true);

    // The empty project has nothing to open, so it starts a conversation in it.
    fireEvent.change(input, { target: { value: 'scale' } });
    fireEvent.click(screen.getByRole('option', { name: /Go to project Suzuki scale-up/ }));
    const made = Object.values(useChatStore.getState().conversations).find(
      (c) => c.projectId === 'p2',
    );
    expect(made).toBeTruthy();
    expect(screen.getByTestId('where').textContent).toBe(`/c/${made?.id}`);
  });
});
