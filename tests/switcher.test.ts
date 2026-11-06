/**
 * What the quick switcher lists for what was typed.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import {
  fuzzyScore,
  parseQuery,
  projectItems,
  rankConversations,
  rootItems,
} from '../src/state/switcher.ts';
import { neighbour, nextAttention, listedOrder } from '../src/state/navigation.ts';
import type { Project } from '../src/api/projects.ts';
import type { AssistantMessage, Conversation, LiveTurn } from '../src/state/types.ts';

const now = Date.now();

const assistant = (over: Partial<AssistantMessage> = {}): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  at: now - 10_000,
  status: 'done',
  streamedText: '',
  finalText: 'An answer.',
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
  endedAt: now - 5_000,
  error: null,
  ...over,
});

const conv = (id: string, title: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'local',
  title,
  createdAt: 0,
  updatedAt: now - 5_000,
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [{ id: 'u1', role: 'user', text: `about ${title}`, at: now - 10_000 }, assistant()],
  contextLost: false,
  ...over,
});

const project = (id: string, name: string): Project => ({
  id,
  name,
  color: 'teal',
  archived: false,
});

const live = (id: string): LiveTurn => ({
  conversationId: id,
  messageId: 'a1',
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt: now - 3_000,
});

const asking = (): Conversation['messages'] => [
  { id: 'u1', role: 'user', text: 'q', at: now - 10_000 },
  assistant({
    trace: [
      { id: 'q', at: now - 6_000, kind: 'question', question: { question: 'Which?', options: [] } },
    ],
  }),
];

const seed = (
  list: Conversation[],
  turns: Record<string, LiveTurn> = {},
  activeId: string | null = null,
): void => {
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId,
    turns,
    heldSends: {},
    jobFeed: [],
  });
};

const ids = (hits: { id: string }[]): string[] => hits.map((h) => h.id);
const rank = (text: string, projects: Project[] | null = null) =>
  rankConversations(useChatStore.getState(), parseQuery(text), projects, false);

beforeEach(() => seed([]));

describe('parseQuery', () => {
  it('takes the filter words and @project out of the text', () => {
    expect(parseQuery('is:Running ligand @suz is:needs')).toEqual({
      words: ['ligand'],
      running: true,
      fresh: false,
      needs: true,
      project: 'suz',
    });
  });

  it('keeps plain words that happen to be filter names as search terms', () => {
    expect(parseQuery('new running needs')).toEqual({
      words: ['new', 'running', 'needs'],
      running: false,
      fresh: false,
      needs: false,
      project: null,
    });
  });
});

describe('fuzzyScore', () => {
  it('ranks the start of the text over the start of a word over inside a word over scattered letters', () => {
    const scores = [
      fuzzyScore('lig', 'ligand screen'),
      fuzzyScore('lig', 'base ligand'),
      fuzzyScore('lig', 'obligate'),
      fuzzyScore('lgs', 'ligand screen'),
    ];
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(new Set(scores).size).toBe(4);
    expect(fuzzyScore('xyz', 'ligand screen')).toBe(0);
  });
});

describe('ranking conversations', () => {
  it('puts what needs the person first, then news, then work in flight, when nothing is typed', () => {
    seed(
      [
        conv('idle', 'Idle one'),
        conv('run', 'Running one'),
        conv('new', 'News one', { lastViewedAt: now - 60_000 }),
        conv('ask', 'Asks one', { messages: asking() }),
      ],
      { run: live('run') },
    );
    expect(ids(rank(''))).toEqual(['ask', 'new', 'run', 'idle']);
  });

  it('matches title and project fuzzily, then what was said, in that order', () => {
    seed([
      conv('a', 'Palladium screen'),
      conv('b', 'Notes', {
        messages: [{ id: 'u', role: 'user', text: 'the palladium loading', at: now - 5_000 }],
      }),
      conv('c', 'Other', { projectId: 'p1' }),
    ]);
    const projects = [project('p1', 'Palladium work')];
    expect(ids(rank('pall', projects))).toEqual(['a', 'c', 'b']);
    expect(rank('zzz')).toEqual([]);
  });

  it('narrows by is:running, is:new and is:needs, and by @project', () => {
    seed(
      [
        conv('run', 'Running one', { projectId: 'p1' }),
        conv('new', 'News one', { lastViewedAt: now - 60_000 }),
        conv('ask', 'Asks one', { messages: asking() }),
      ],
      { run: live('run') },
    );
    const projects = [project('p1', 'Suzuki')];
    expect(ids(rank('is:running'))).toEqual(['run']);
    expect(ids(rank('is:new'))).toEqual(['new']);
    expect(ids(rank('is:needs'))).toEqual(['ask']);
    // A title that merely contains the word is found by searching, not swallowed as a filter.
    expect(ids(rank('news'))).toEqual(['new']);
    expect(ids(rank('@suz', projects))).toEqual(['run']);
  });
});

describe('the list', () => {
  const ctx = { projects: [project('p1', 'Suzuki')], viewing: false };

  it('starts with a new conversation in the current project, so Mod+K then Enter is the old shortcut', () => {
    seed([conv('a', 'Alpha', { projectId: 'p1' })], {}, 'a');
    const items = rootItems(useChatStore.getState(), '', {
      ...ctx,
      currentProject: project('p1', 'Suzuki'),
    });
    expect(items[0]).toEqual({ kind: 'new', label: 'New conversation in Suzuki' });
    expect(rootItems(useChatStore.getState(), '', { ...ctx, currentProject: null })[0]).toEqual({
      kind: 'new',
      label: 'New conversation',
    });
  });

  it('offers Activity, Jobs, moving the open conversation and stopping a running answer', () => {
    seed([conv('a', 'Alpha'), conv('b', 'Beta')], { b: live('b') }, 'a');
    const labels = rootItems(useChatStore.getState(), '', { ...ctx, currentProject: null })
      .filter((i) => i.kind === 'action')
      .map((i) => (i.kind === 'action' ? i.label : ''));
    expect(labels).toEqual([
      'Open Activity',
      'Open durable runs',
      'Move “Alpha” to a project…',
      'Stop the answer in “Beta”',
    ]);
  });

  it('puts the best match first once words are typed, with a new conversation below', () => {
    seed([conv('a', 'Alpha')], {}, 'a');
    const items = rootItems(useChatStore.getState(), 'alp', { ...ctx, currentProject: null });
    expect(items.map((i) => i.kind).slice(0, 2)).toEqual(['conversation', 'new']);
  });

  it('hides the project action without projects, and every action behind a filter word', () => {
    seed([conv('a', 'Alpha')], {}, 'a');
    const without = rootItems(useChatStore.getState(), '', {
      projects: null,
      viewing: false,
      currentProject: null,
    });
    expect(JSON.stringify(without)).not.toContain('Move');
    const filtered = rootItems(useChatStore.getState(), 'is:running', {
      ...ctx,
      currentProject: null,
    });
    expect(filtered.some((i) => i.kind === 'action' || i.kind === 'new')).toBe(false);
  });

  it('lists "No project" and the active projects when choosing where to file', () => {
    const items = projectItems('', [
      project('p1', 'Suzuki'),
      { ...project('p2', 'Old'), archived: true },
    ]);
    expect(items.map((i) => (i.kind === 'project' ? i.label : ''))).toEqual([
      'No project',
      'Suzuki',
    ]);
    expect(projectItems('suz', [project('p1', 'Suzuki')]).length).toBe(1);
  });
});

describe('moving through the list by key', () => {
  it('goes to the next row, stops at the ends and starts at the first', () => {
    const order = ['a', 'b', 'c'];
    expect(neighbour(order, 'a', 1)).toBe('b');
    expect(neighbour(order, 'c', 1)).toBeNull();
    expect(neighbour(order, 'a', -1)).toBeNull();
    expect(neighbour(order, null, 1)).toBe('a');
    expect(neighbour(order, 'gone', -1)).toBe('c');
    expect(neighbour([], 'a', 1)).toBeNull();
  });

  it('cycles through what needs the person, skipping the one on screen', () => {
    seed(
      [
        conv('a', 'Alpha', { lastActivityAt: now - 4 }),
        conv('b', 'Beta', { messages: asking(), lastActivityAt: now - 3 }),
        conv('c', 'Gamma', { lastActivityAt: now - 2 }),
        conv('d', 'Delta', { lastViewedAt: now - 60_000, lastActivityAt: now - 1 }),
      ],
      {},
      'a',
    );
    const s = useChatStore.getState();
    const order = listedOrder(s, true, null);
    // The strip comes first: Beta needs the person; Delta holds news.
    expect(order[0]).toBe('b');
    expect(nextAttention(s, order, 'a', 1)).toBe('b');
    expect(nextAttention(s, order, 'b', 1)).toBe('d');
    expect(nextAttention(s, order, 'd', 1)).toBe('b');
    expect(nextAttention(s, order, 'b', -1)).toBe('d');
  });

  it('finds nothing when nothing is waiting', () => {
    seed([conv('a', 'Alpha'), conv('b', 'Beta')], {}, 'a');
    const s = useChatStore.getState();
    expect(nextAttention(s, listedOrder(s, true, null), 'a', 1)).toBeNull();
  });
});
