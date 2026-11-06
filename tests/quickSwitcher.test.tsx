/**
 * The quick switcher as a combobox: what the keyboard and a screen reader meet.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { QuickSwitcher } from '../src/components/QuickSwitcher.tsx';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { resetProjects, useProjects } from '../src/state/projects.ts';
import type { AssistantMessage, Conversation } from '../src/state/types.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const Where = (): React.JSX.Element => <p data-testid="where">{useLocation().pathname}</p>;

const answer = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: Date.now() - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'Done.',
  confidence: null,
  unsupportedClaims: [],
  reviewRequired: false,
  verifiedBy: null,
  degradedConnectors: [],
  partialReason: null,
  queued: false,
  trace: [],
  latestPlan: null,
  latestPlanHash: null,
  latestPlanScope: null,
  endedAt: Date.now() - 5_000,
  error: null,
  ...over,
});

const make = (title: string, over: Partial<Conversation> = {}): Conversation => ({
  ...newConversation(),
  title,
  sessionId: title.toLowerCase().padEnd(32, '0'),
  lastViewedAt: Date.now(),
  messages: [{ id: 'u', role: 'user', text: 'q', at: Date.now() - 9_000 }, answer()],
  ...over,
});

let restore: (() => void) | null = null;
const patches: unknown[] = [];

beforeEach(() => {
  cleanup();
  patches.length = 0;
  resetProjects();
  restore = stubFetch((_url, init) => {
    if (init?.method === 'PATCH') patches.push(JSON.parse(String(init.body)));
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  }).restore;
  const alpha = make('Alpha');
  const beta = make('Beta', {
    messages: [
      { id: 'u', role: 'user', text: 'q', at: Date.now() - 9_000 },
      answer({
        trace: [
          {
            id: 'q',
            at: Date.now() - 6_000,
            kind: 'question',
            question: { question: 'Which?', options: [] },
          },
        ],
      }),
    ],
  });
  useChatStore.setState({
    conversations: { [alpha.id]: alpha, [beta.id]: beta },
    order: [alpha.id, beta.id],
    activeId: alpha.id,
    turns: {},
    heldSends: {},
    jobFeed: [],
  });
});
afterEach(() => {
  cleanup();
  restore?.();
});

const open = (onOpenChange = vi.fn()) => {
  render(
    <MemoryRouter initialEntries={['/c/start']}>
      <QuickSwitcher open onOpenChange={onOpenChange} />
      <Where />
    </MemoryRouter>,
  );
  return { onOpenChange, input: screen.getByRole('combobox') as HTMLInputElement };
};

describe('the quick switcher', () => {
  it('is a combobox whose highlighted option the input names, "New conversation" first', () => {
    const { input } = open();
    const options = screen.getAllByRole('option');
    expect(options[0]?.textContent).toContain('New conversation');
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(screen.getByRole('dialog', { name: 'Switch conversation' })).toBeTruthy();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const moved = screen.getAllByRole('option');
    expect(moved[0]?.getAttribute('aria-selected')).toBe('false');
    expect(moved[1]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(moved[1]?.id);
    // Up from the top wraps to the end.
    fireEvent.keyDown(input, { key: 'Home' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input.getAttribute('aria-activedescendant')).toBe(moved.at(-1)?.id);
  });

  it('keeps the highlight on the same conversation when the list re-ranks under it', async () => {
    const { input } = open();
    const options = screen.getAllByRole('option');
    const target = options.find((o) => o.textContent?.includes('Alpha')) as HTMLElement;
    fireEvent.mouseMove(target);
    const alpha = Object.values(useChatStore.getState().conversations).find(
      (c) => c.title === 'Alpha',
    ) as Conversation;
    // Another conversation becomes the most urgent and takes the row above Alpha.
    act(() => {
      useChatStore.setState((s) => ({
        conversations: {
          ...s.conversations,
          [alpha.id]: { ...alpha, lastViewedAt: 0, lastActivityAt: 1 },
        },
      }));
    });
    await waitFor(() =>
      expect(
        screen.getAllByRole('option').find((o) => o.getAttribute('aria-selected') === 'true')
          ?.textContent,
      ).toContain('Alpha'),
    );
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('where').textContent).toBe(`/c/${alpha.id}`);
  });

  it('ignores a key that an input method is composing with', () => {
    const { input, onOpenChange } = open();
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByTestId('where').textContent).toBe('/c/start');
  });

  it('starts a new conversation on Enter, as the old Mod+K did, and closes', () => {
    const { input, onOpenChange } = open();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('where').textContent).toMatch(/^\/c\/(?!start)/);
    expect(Object.keys(useChatStore.getState().conversations)).toHaveLength(3);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('finds a conversation by what was typed and opens it', () => {
    const { input } = open();
    fireEvent.change(input, { target: { value: 'bet' } });
    const options = screen.getAllByRole('option');
    // The best match leads; a new conversation is the last step down.
    expect(options[0]?.textContent).toContain('Beta');
    expect(options.at(-1)?.textContent).toContain('New conversation');
    // The status is in the row, in words as well as a shape.
    expect(options[0]?.textContent).toContain('Question for you');
    fireEvent.keyDown(input, { key: 'Enter' });
    const beta = Object.values(useChatStore.getState().conversations).find(
      (c) => c.title === 'Beta',
    );
    expect(screen.getByTestId('where').textContent).toBe(`/c/${beta?.id}`);
  });

  it('filters by state words', () => {
    const { input } = open();
    fireEvent.change(input, { target: { value: 'is:needs' } });
    // A state word replaces text matching: no new-conversation or action rows beside the results.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Beta'),
    ]);
    fireEvent.change(input, { target: { value: 'zzzz' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('New conversation'),
    ]);
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it('stops a running answer from its action', () => {
    const stop = vi.fn();
    const alpha = Object.values(useChatStore.getState().conversations).find(
      (c) => c.title === 'Alpha',
    );
    useChatStore.setState({
      turns: {
        [alpha?.id ?? '']: {
          conversationId: alpha?.id ?? '',
          messageId: 'a1',
          abort: new AbortController(),
          stop,
          abandon: () => undefined,
          startedAt: Date.now(),
        },
      },
    });
    const { input } = open();
    fireEvent.change(input, { target: { value: 'stop' } });
    fireEvent.click(within(screen.getByRole('listbox')).getByText(/Stop the answer in “Alpha”/));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('files the open conversation in a project, in two steps', async () => {
    useProjects.setState({
      status: 'ready',
      projects: [{ id: 'p1', name: 'Suzuki', color: 'teal', archived: false }],
    });
    const { input } = open();
    fireEvent.click(screen.getByText(/Move “Alpha” to a project/));
    expect((screen.getByRole('combobox') as HTMLInputElement).placeholder).toBe('Find a project');
    fireEvent.change(input, { target: { value: 'suz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    const alpha = Object.values(useChatStore.getState().conversations).find(
      (c) => c.title === 'Alpha',
    );
    expect(alpha?.projectId).toBe('p1');
    await waitFor(() => expect(patches).toEqual([{ project_id: 'p1' }]));
  });
});

describe('the switcher’s filter chips', () => {
  it('apply their filter when tapped, so a touch screen needs no keyboard for them', () => {
    const { input } = open();
    fireEvent.click(screen.getByRole('button', { name: 'is:needs' }));
    expect(input.value).toBe('is:needs ');
    expect(document.activeElement).toBe(input);
    for (const option of screen.getAllByRole('option')) {
      if (option.textContent?.includes('New conversation')) continue;
      expect(option.textContent).toBeTruthy();
    }
  });

  it('tells a listener that no conversation matches and that New conversation is first', () => {
    const { input } = open();
    fireEvent.change(input, { target: { value: 'zzzzqqqq' } });
    expect(screen.getByRole('status').textContent).toMatch(/No conversation matches/);
    expect(screen.getAllByRole('option')[0]?.textContent).toContain('New conversation');
  });
});
