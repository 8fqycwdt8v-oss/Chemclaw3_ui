/**
 * The sidebar as a keyboard and a small screen meet it: secondary views behind "More", one tab stop
 * for the list with arrow keys inside it, row actions from the context-menu key, the switcher a
 * chip away, and the rows lifted into the strip naming their project.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SidebarBody } from '../src/components/Sidebar.tsx';
import { newConversation, useChatStore } from '../src/state/chatStore.ts';
import { resetProjectsProbe } from '../src/api/projects.ts';
import { resetProjects, useProjects } from '../src/state/projects.ts';
import { setSwitcherOpener } from '../src/state/switcherEvents.ts';
import type { Conversation } from '../src/state/types.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

let restore: (() => void) | null = null;

const conv = (title: string, over: Partial<Conversation> = {}): Conversation => ({
  ...newConversation(),
  title,
  sessionId: title.toLowerCase().replaceAll(' ', '').padEnd(32, '0'),
  lastViewedAt: Date.now(),
  ...over,
});

const asking: Conversation['messages'] = [
  { id: 'u', role: 'user', text: 'q', at: Date.now() - 9_000 },
  {
    id: 'a',
    role: 'assistant',
    at: Date.now() - 8_000,
    status: 'done',
    streamedText: '',
    finalText: 'Which?',
    confidence: null,
    unsupportedClaims: [],
    reviewRequired: false,
    verifiedBy: null,
    degradedConnectors: [],
    partialReason: null,
    queued: false,
    trace: [
      {
        id: 'q',
        at: Date.now() - 6_000,
        kind: 'question',
        question: { question: '?', options: [] },
      },
    ],
    latestPlan: null,
    latestPlanHash: null,
    latestPlanScope: null,
    endedAt: Date.now() - 5_000,
    error: null,
  },
];

function seed(rows: Conversation[]): void {
  // The list is newest first by activity, and conversations made in the same millisecond tie:
  // each later one is stamped older, so the rows are in the order given however fast this runs.
  const base = Date.now();
  const list = rows.map((c, i) => ({ ...c, updatedAt: base - i, lastActivityAt: base - i }));
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: list[0]?.id ?? null,
    turns: {},
    heldSends: {},
    jobFeed: [],
    awaiting: [],
  });
}

const renderSidebar = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <SidebarBody />
    </MemoryRouter>,
  );

beforeEach(() => {
  cleanup();
  resetProjects();
  resetProjectsProbe();
  restore = stubFetch(() => new Response('[]', { status: 404 })).restore;
});
afterEach(() => {
  cleanup();
  restore?.();
  setSwitcherOpener(null);
});

describe('the footer', () => {
  it('keeps Activity in reach and folds the other views behind "More"', () => {
    seed([conv('One')]);
    renderSidebar();
    const views = screen.getByRole('navigation', { name: 'Other views' });
    expect(within(views).getByRole('button', { name: /^Activity/ })).toBeTruthy();
    expect(within(views).queryByRole('button', { name: 'Review queue' })).toBeNull();
    const more = within(views).getByRole('button', { name: /^More/ });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    for (const name of ['Review queue', 'Experiment protocols', 'My artefacts', 'Durable runs']) {
      expect(within(views).getByRole('button', { name })).toBeTruthy();
    }
    // The reset and notification settings are in the account menu now, not in the way down here.
    expect(screen.queryByRole('button', { name: 'Reset app' })).toBeNull();
    expect(screen.queryByLabelText(/Notify me when work finishes/)).toBeNull();
  });

  it('still shows what is waiting on the person while folded, and opens on one of its views', () => {
    seed([conv('One')]);
    useChatStore.setState({ awaiting: ['r1', 'r2'] });
    const first = renderSidebar();
    expect(screen.getByLabelText('2 waiting on you')).toBeTruthy();
    first.unmount();
    renderSidebar('/jobs');
    expect(screen.getByRole('button', { name: 'Durable runs' })).toBeTruthy();
  });
});

describe('the list', () => {
  it('has one tab stop, which the arrow keys move', () => {
    seed([conv('Alpha'), conv('Beta'), conv('Gamma')]);
    renderSidebar();
    const rows = screen
      .getAllByRole('button')
      .filter((b) => b.hasAttribute('data-row-main')) as HTMLElement[];
    expect(rows).toHaveLength(3);
    // Only the open conversation's row is in the tab order.
    expect(rows.map((r) => r.tabIndex)).toEqual([0, -1, -1]);

    rows[0]?.focus();
    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    expect(rows.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(rows[2] as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(rows[0]);
  });

  it('has one actions button in the tab order, the focused row’s', () => {
    seed([conv('Alpha'), conv('Beta')]);
    renderSidebar();
    const actions = screen.getAllByRole('button', { name: /^Actions for/ });
    expect(actions.map((a) => a.tabIndex)).toEqual([0, -1]);
  });

  it('opens a row’s actions from the context-menu key and from Shift+F10', async () => {
    seed([conv('Alpha')]);
    renderSidebar();
    const row = screen.getByRole('button', { name: /^Alpha/ });
    fireEvent.keyDown(row, { key: 'ContextMenu' });
    expect(await screen.findByRole('menuitem', { name: /Rename/ })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? row, { key: 'Escape' });
    cleanup();
    seed([conv('Alpha')]);
    renderSidebar();
    fireEvent.keyDown(screen.getByRole('button', { name: /^Alpha/ }), {
      key: 'F10',
      shiftKey: true,
    });
    expect(await screen.findByRole('menuitem', { name: /Rename/ })).toBeTruthy();
  });
});

describe('the search field', () => {
  it('carries a key chip that opens the switcher, beside the filter', () => {
    const open = vi.fn();
    setSwitcherOpener(open);
    seed([conv('One')]);
    renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: /to open the quick switcher/ }));
    expect(open).toHaveBeenCalledTimes(1);
    // The filter is still there.
    expect(screen.getByRole('searchbox', { name: 'Search conversations' })).toBeTruthy();
  });
});

describe('what needs you, lifted out of its project', () => {
  it('names the project on the row', async () => {
    resetProjects();
    resetProjectsProbe();
    restore?.();
    restore = stubFetch((url) =>
      /\/projects(\?.*)?$/.test(url)
        ? new Response(JSON.stringify([{ id: 'p1', name: 'Suzuki coupling', color: 'teal' }]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }),
    ).restore;
    seed([conv('Solvent question', { projectId: 'p1', messages: asking })]);
    renderSidebar();
    const strip = await screen.findByRole('list', { name: 'Needs you' });
    // Once the projects have loaded: the row says whose it is.
    expect(await within(strip).findByText(/Suzuki coupling/)).toBeTruthy();
    expect(useProjects.getState().status).toBe('ready');
  });
});
