/**
 * The sidebar with and without projects: the group-by UI exists only when the service has them,
 * rows carry their status, and a row can be filed by dragging or from its menu.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { SidebarBody } from '../src/components/Sidebar.tsx';
import { StatusGlyph, STATE_LABEL } from '../src/components/chem/StatusGlyph.tsx';
import { forgetLocalHistory, newConversation, useChatStore } from '../src/state/chatStore.ts';
import { resetProjects } from '../src/state/projects.ts';
import { resetProjectsProbe } from '../src/api/projects.ts';
import type { ConversationState } from '../src/state/conversationStatus.ts';
import { stubFetch } from './helpers.ts';

vi.mock('../src/auth/AuthContext.tsx', () => {
  const value = { auth: { getAccessToken: async () => null, mode: 'dev' }, ready: true };
  return { useAuth: () => value, useIsReviewer: () => true };
});

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const PROJECTS = [
  { id: 'p1', name: 'Suzuki', color: 'teal' },
  { id: 'p2', name: 'Buchwald', color: 'rose' },
];

let restore: (() => void) | null = null;
const patches: { url: string; body: unknown }[] = [];

function serve(projects: unknown | null): void {
  restore = stubFetch((url, init) => {
    if (init?.method === 'PATCH') {
      patches.push({ url, body: JSON.parse(String(init.body)) });
      return json({});
    }
    if (/\/projects(\?.*)?$/.test(url)) {
      return projects === null ? json({ detail: 'not found' }, 404) : json(projects);
    }
    return json([]);
  }).restore;
}

function seed(): { a: string; b: string } {
  const a = { ...newConversation(), title: 'Ligand screen', projectId: 'p1' };
  const b = { ...newConversation(), title: 'Base screen' };
  // `a` ended an answer after it was last looked at: news.
  a.lastViewedAt = Date.now() - 60_000;
  a.updatedAt = Date.now() - 10_000;
  a.messages = [
    { id: 'u', role: 'user', text: 'q', at: Date.now() - 20_000 },
    {
      id: 'x',
      role: 'assistant',
      at: Date.now() - 15_000,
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
      endedAt: Date.now() - 10_000,
      error: null,
    },
  ];
  a.sessionId = 'a'.repeat(32);
  b.sessionId = 'b'.repeat(32);
  useChatStore.setState({
    conversations: { [a.id]: a, [b.id]: b },
    order: [a.id, b.id],
    activeId: b.id,
    turns: {},
    heldSends: {},
    jobFeed: [],
  });
  return { a: a.id, b: b.id };
}

const renderSidebar = () =>
  render(
    <MemoryRouter>
      <SidebarBody />
    </MemoryRouter>,
  );

beforeEach(() => {
  cleanup();
  patches.length = 0;
  // The folded groups live in module state: a test that folds one must not leave it folded.
  forgetLocalHistory();
  resetProjects();
  resetProjectsProbe();
});
afterEach(() => {
  cleanup();
  restore?.();
  restore = null;
  localStorage.clear();
});

describe('a service without projects', () => {
  it('shows the plain list and none of the project controls', async () => {
    serve(null);
    seed();
    renderSidebar();
    expect(await screen.findByRole('button', { name: /^Ligand screen/ })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
    expect(screen.queryByText('No project')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Suzuki/ })).toBeNull();
  });
});

describe('a service with projects', () => {
  it('does not call a group empty when its conversation is waiting in the strip above', async () => {
    serve(PROJECTS);
    const { a } = seed();
    // `a` asks the person a question, so it is listed under "Needs you" and not in its group.
    const conv = useChatStore.getState().conversations[a];
    const answer = conv?.messages[1];
    if (conv && answer?.role === 'assistant') {
      answer.trace = [
        {
          id: 'q',
          at: Date.now() - 12_000,
          kind: 'question',
          question: { question: 'Which?', options: [] },
        },
      ];
      useChatStore.setState({ conversations: { ...useChatStore.getState().conversations } });
    }
    renderSidebar();
    const group = await screen.findByRole('list', { name: 'Suzuki' });
    expect(within(group).getByText('1 is in Needs you above.')).toBeTruthy();
    expect(within(group).queryByText(/^Empty/)).toBeNull();
    // A group with nothing anywhere still names both ways to file something in it.
    const other = await screen.findByRole('list', { name: 'Buchwald' });
    expect(within(other).getByText(/Move to project… on a conversation, or drag one/)).toBeTruthy();
  });

  it('groups conversations under collapsible headings with a one-line aggregate', async () => {
    serve(PROJECTS);
    seed();
    renderSidebar();
    const heading = await screen.findByRole('heading', { name: /Suzuki/ });
    expect(heading.textContent).toContain('Suzuki');
    // Counts are a glyph and a number, with the whole sentence in the button's name.
    expect(within(heading).getByRole('button', { name: /^Suzuki\s*,\s*1 new$/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'No project' })).toBeTruthy();
    const toggle = within(heading).getByRole('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: /^Ligand screen/ })).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /^Ligand screen/ })).toBeNull();
    // Still told what is inside while it is folded.
    expect(within(heading).getByRole('button', { name: /^Suzuki\s*,\s*1 new$/ })).toBe(toggle);
  });

  it('shows every search match even inside a folded group', async () => {
    serve(PROJECTS);
    seed();
    renderSidebar();
    fireEvent.click(
      within(await screen.findByRole('heading', { name: /Suzuki/ })).getByRole('button'),
    );
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search conversations' }), {
      target: { value: 'ligand' },
    });
    expect(await screen.findByRole('button', { name: /^Ligand screen/ })).toBeTruthy();
  });

  it('files a row dropped on a heading, and writes it to the service', async () => {
    serve(PROJECTS);
    const { b } = seed();
    renderSidebar();
    const target = (await screen.findByRole('heading', { name: /Buchwald/ }))
      .parentElement as HTMLElement;
    const data: Record<string, string> = { 'application/x-chemclaw-conversation': b };
    fireEvent.dragOver(target, {
      dataTransfer: {
        types: Object.keys(data),
        dropEffect: 'move',
        getData: (k: string) => data[k],
      },
    });
    fireEvent.drop(target, {
      dataTransfer: { types: Object.keys(data), getData: (k: string) => data[k] },
    });
    expect(useChatStore.getState().conversations[b]?.projectId).toBe('p2');
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]?.body).toEqual({ project_id: 'p2' });
  });

  it('offers "Move to project…" in the row menu, the keyboard way to the same act', async () => {
    serve(PROJECTS);
    const { b } = seed();
    renderSidebar();
    await screen.findByRole('heading', { name: /Suzuki/ });
    const trigger = screen.getByRole('button', { name: 'Actions for Base screen' });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' });
    const sub = await screen.findByRole('menuitem', { name: /Move to project/ });
    fireEvent.keyDown(sub, { key: 'ArrowRight' });
    const item = await screen.findByRole('menuitemradio', { name: /Suzuki/ });
    fireEvent.keyDown(item, { key: 'Enter' });
    await waitFor(() => expect(useChatStore.getState().conversations[b]?.projectId).toBe('p1'));
  });

  it('renames a conversation in place with Enter', async () => {
    serve(PROJECTS);
    const { b } = seed();
    renderSidebar();
    await screen.findByRole('heading', { name: /Suzuki/ });
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions for Base screen' }), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Rename' }), { key: 'Enter' });
    const field = await screen.findByRole('textbox', { name: 'Conversation name' });
    fireEvent.change(field, { target: { value: 'Base and ligand' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(useChatStore.getState().conversations[b]?.title).toBe('Base and ligand'),
    );
    await waitFor(() =>
      expect(patches.some((p) => JSON.stringify(p.body).includes('Base and ligand'))).toBe(true),
    );
  });

  it('creates a project from the form', async () => {
    serve(PROJECTS);
    seed();
    const created: unknown[] = [];
    restore?.();
    restore = stubFetch((url, init) => {
      if (init?.method === 'POST' && /\/projects(\?.*)?$/.test(url)) {
        created.push(JSON.parse(String(init.body)));
        return json({ id: 'p3', name: 'Heck', color: 'violet' }, 201);
      }
      if (/\/projects(\?.*)?$/.test(url)) return json(PROJECTS);
      return json([]);
    }).restore;
    renderSidebar();
    fireEvent.click(await screen.findByRole('button', { name: 'New project' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Project name' }), {
      target: { value: 'Heck' },
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Violet' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('heading', { name: /Heck/ })).toBeTruthy();
    expect(created).toEqual([{ name: 'Heck', color: 'violet' }]);
  });
});

describe('the Activity link', () => {
  it('carries the number of answers and calculations running', async () => {
    serve(null);
    const { a } = seed();
    useChatStore.setState({
      turns: {
        [a]: {
          conversationId: a,
          messageId: 'x',
          abort: new AbortController(),
          stop: () => undefined,
          abandon: () => undefined,
          startedAt: Date.now(),
        },
      },
    });
    renderSidebar();
    const link = await screen.findByRole('button', { name: /^Activity/ });
    expect(within(link).getByLabelText('1 running')).toBeTruthy();
  });

  it('counts a message waiting for a free slot, as the top bar does', async () => {
    serve(null);
    const { b } = seed();
    useChatStore.setState({
      heldSends: { [b]: { text: 'next', since: Date.now() - 1_000, retryAt: null, attempts: 0 } },
    });
    renderSidebar();
    const link = await screen.findByRole('button', { name: /^Activity/ });
    expect(within(link).getByLabelText('1 running')).toBeTruthy();
  });

  it('has no badge while nothing runs', async () => {
    serve(null);
    seed();
    renderSidebar();
    const link = await screen.findByRole('button', { name: /^Activity/ });
    expect(within(link).queryByLabelText(/running/)).toBeNull();
  });
});

describe('a row’s status', () => {
  it('is bold for news, and its name still starts with the title', async () => {
    serve(null);
    seed();
    renderSidebar();
    const row = await screen.findByRole('button', { name: /^Ligand screen/ });
    expect(row.textContent).toContain('Answer ready');
    expect(row.querySelector('.font-semibold')?.textContent).toBe('Ligand screen');
    expect(row.getAttribute('aria-label')).toBeNull();
    expect(row.textContent).toContain(STATE_LABEL.unread);
  });

  it('shows what came out under a row that holds news, and nothing under one that does not', async () => {
    serve(null);
    const { b } = seed();
    renderSidebar();
    const row = await screen.findByRole('button', { name: /^Ligand screen/ });
    // The answer's first line, as plain text.
    expect(row.textContent).toContain('Done.');
    const quiet = screen.getByRole('button', { name: /^Base screen/ });
    expect(quiet.textContent).not.toContain('Done.');
    void b;
  });
});

describe('the status glyph', () => {
  const states: ConversationState[] = [
    'needs_you',
    'failed',
    'answering',
    'in_line',
    'calculating',
    'unread',
    'interrupted',
  ];

  it('has a shape and a sentence of its own for every state, not a colour alone', () => {
    const shapes = new Set<string>();
    for (const state of states) {
      const { container, unmount } = render(<StatusGlyph state={state} runningJobs={2} />);
      const shape = container.querySelector('[aria-hidden]');
      expect(shape?.innerHTML.length).toBeGreaterThan(0);
      shapes.add(shape?.innerHTML.replace(/class="[^"]*"/g, '') ?? '');
      expect(screen.getByText(STATE_LABEL[state])).toBeTruthy();
      unmount();
    }
    expect(shapes.size).toBe(states.length);
  });

  it('is an empty box for an idle conversation so titles still line up', () => {
    const { container } = render(<StatusGlyph state="idle" />);
    expect(container.firstElementChild?.className).toContain('size-4');
    expect(container.textContent).toBe('');
  });
});

describe('an archived project', () => {
  const ARCHIVED = [
    { id: 'p1', name: 'Suzuki', color: 'teal', archived_at: '2026-11-01T00:00:00Z' },
    { id: 'p2', name: 'Buchwald', color: 'rose' },
  ];

  it('keeps its conversations with it, behind the archive heading, not under "No project"', async () => {
    serve(ARCHIVED);
    seed();
    renderSidebar();
    await screen.findByRole('heading', { name: /Buchwald/ });
    // Parked, so neither a group of its own nor in the flat list until the archive is opened.
    expect(screen.queryByRole('button', { name: /^Ligand screen/ })).toBeNull();
    const noProject = screen.getByRole('list', { name: 'No project' });
    expect(within(noProject).queryByRole('button', { name: /^Ligand screen/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Archived projects \(1\)/ }));
    const archive = screen.getByRole('list', { name: 'Suzuki, archived' });
    expect(within(archive).getByRole('button', { name: /^Ligand screen/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Restore project Suzuki' })).toBeTruthy();
  });

  it('shows a search match inside it, though the archive is folded', async () => {
    serve(ARCHIVED);
    seed();
    renderSidebar();
    await screen.findByRole('heading', { name: /Buchwald/ });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search conversations' }), {
      target: { value: 'ligand' },
    });
    expect(await screen.findByRole('button', { name: /^Ligand screen/ })).toBeTruthy();
  });
});

describe('what a sign-out leaves of the sidebar', () => {
  it('reads each project’s conversations again for the next account', async () => {
    const pages: string[] = [];
    restore = stubFetch((url) => {
      if (/\/sessions\?.*project=/.test(url)) pages.push(url);
      if (/\/projects(\?.*)?$/.test(url)) return json(PROJECTS);
      return json([]);
    }).restore;
    vi.spyOn(useChatStore.persist, 'clearStorage').mockImplementation(() => undefined);
    // Earlier cases in this file have read these pages already.
    forgetLocalHistory();
    seed();
    const first = renderSidebar();
    await waitFor(() => expect(pages.length).toBeGreaterThanOrEqual(2));
    const before = pages.length;
    first.unmount();

    forgetLocalHistory();
    seed();
    renderSidebar();
    await waitFor(() => expect(pages.length).toBeGreaterThan(before));
  });
});

describe('which groups are folded', () => {
  it('is remembered for the signed-in account, not for the browser', async () => {
    serve(PROJECTS);
    seed();
    useChatStore.setState({ viewer: 'oid-9' });
    renderSidebar();
    const heading = await screen.findByRole('heading', { name: /Suzuki/ });
    fireEvent.click(within(heading).getByRole('button'));
    expect(localStorage.getItem('chemclaw.sidebar.collapsed.oid-9')).not.toBeNull();
    expect(localStorage.getItem('chemclaw.sidebar.collapsed')).toBeNull();
    useChatStore.setState({ viewer: null });
  });
});
