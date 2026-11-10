/**
 * What the sidebar lists and in which order: the strip, the project groups, their aggregates.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import { laneCountsKey } from '../src/state/conversationStatus.ts';
import {
  parseSidebarLayout,
  sidebarLayout,
  sidebarLayoutKey,
  type SidebarLayout,
} from '../src/state/sidebarLayout.ts';
import { aggregate } from '../src/components/SidebarProjects.tsx';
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

const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'local',
  title: `Title ${id}`,
  createdAt: 0,
  updatedAt: now - 5_000,
  // Viewed after the last answer: nothing is news unless a case says so.
  lastViewedAt: now,
  lastActivityAt: now - 1_000,
  messages: [{ id: 'u1', role: 'user', text: `question ${id}`, at: now - 10_000 }, assistant()],
  contextLost: false,
  ...over,
});

const project = (id: string, over: Partial<Project> = {}): Project => ({
  id,
  name: id.toUpperCase(),
  color: 'sky',
  archived: false,
  ...over,
});

const live = (id: string): LiveTurn => ({
  conversationId: id,
  messageId: 'a1',
  abort: new AbortController(),
  stop: () => undefined,
  abandon: () => undefined,
  startedAt: now - 3_000,
});

const seed = (list: Conversation[], turns: Record<string, LiveTurn> = {}): void => {
  useChatStore.setState({
    conversations: Object.fromEntries(list.map((c) => [c.id, c])),
    order: list.map((c) => c.id),
    activeId: null,
    turns,
    heldSends: {},
    jobFeed: [],
  });
};

const layout = (projects: Project[] | null, needle = ''): SidebarLayout =>
  sidebarLayout(useChatStore.getState(), needle, false, projects);

const ids = (l: SidebarLayout, key: string): string[] =>
  l.groups.find((g) => g.key === key)?.ids ?? [];

beforeEach(() => seed([]));

describe('the sidebar layout without projects', () => {
  it('is one list plus the conversations shared with the person', () => {
    seed([conv('a'), conv('b', { membership: { owner: 'dana' } })]);
    const l = layout(null);
    expect(l.groups.map((g) => g.key)).toEqual(['none', 'shared']);
    expect(ids(l, 'none')).toEqual(['a']);
    expect(ids(l, 'shared')).toEqual(['b']);
  });

  it('ignores a filing the service no longer offers', () => {
    seed([conv('a', { projectId: 'p1' })]);
    expect(ids(layout(null), 'none')).toEqual(['a']);
  });
});

describe('the sidebar layout with projects', () => {
  it('groups by project in the service’s order, then "No project", then shared', () => {
    seed([
      conv('a', { projectId: 'p2', lastActivityAt: now - 1 }),
      conv('b', { projectId: 'p1' }),
      conv('c'),
      conv('d', { membership: { owner: 'dana' } }),
      conv('e', { projectId: 'p2', membership: { owner: 'dana' } }),
    ]);
    const l = layout([project('p1'), project('p2')]);
    expect(l.groups.map((g) => g.key)).toEqual(['project:p1', 'project:p2', 'none', 'shared']);
    expect(ids(l, 'project:p2')).toEqual(['a', 'e']);
    expect(ids(l, 'project:p1')).toEqual(['b']);
    expect(ids(l, 'none')).toEqual(['c']);
    expect(ids(l, 'shared')).toEqual(['d']);
  });

  it('shows an unknown project’s conversations under "No project"', () => {
    seed([conv('a', { projectId: 'p1' }), conv('b', { projectId: 'gone' })]);
    const l = layout([project('p1')]);
    expect(ids(l, 'none')).toEqual(['b']);
    expect(ids(l, 'project:p1')).toEqual(['a']);
  });

  it('keeps an archived project’s conversations in its own group, not "No project"', () => {
    seed([conv('a', { projectId: 'p1' }), conv('b'), conv('c', { projectId: 'p2' })]);
    const l = layout([project('p1', { archived: true }), project('p2')]);
    expect(ids(l, 'project:p1')).toEqual(['a']);
    expect(l.groups.find((g) => g.key === 'project:p1')?.archived).toBe(true);
    expect(ids(l, 'none')).toEqual(['b']);
    // After the live groups, so it is never a place a row is dropped into by accident.
    expect(l.groups.map((g) => g.key)).toEqual(['project:p2', 'none', 'project:p1']);
  });

  it('lists an archived project only when it holds a conversation', () => {
    seed([conv('a')]);
    expect(layout([project('p1', { archived: true })]).groups.map((g) => g.key)).toEqual(['none']);
  });

  it('keeps an empty project as a group, so it is a place to drop a row', () => {
    seed([conv('a')]);
    expect(layout([project('p1')]).groups.map((g) => g.key)).toContain('project:p1');
  });

  it('lifts a conversation that needs the person into the strip, once', () => {
    seed([
      conv('a', {
        projectId: 'p1',
        messages: [
          { id: 'u1', role: 'user', text: 'q', at: now - 10_000 },
          assistant({
            trace: [
              {
                id: 'q',
                at: now - 6_000,
                kind: 'question',
                question: { question: 'Which?', options: [] },
              },
            ],
          }),
        ],
      }),
      conv('b', { projectId: 'p1' }),
    ]);
    const l = layout([project('p1')]);
    expect(l.strip).toEqual(['a']);
    expect(ids(l, 'project:p1')).toEqual(['b']);
    // Counted where it is listed, which is the strip: the group's own counts cover its own rows.
    expect(l.groups[0]).toMatchObject({ running: 0, news: 0 });
  });

  it('counts what is running and what is new per group, and running work overall', () => {
    seed(
      [
        conv('a', { projectId: 'p1' }),
        conv('b', { projectId: 'p1', lastViewedAt: now - 60_000, updatedAt: now - 30_000 }),
        conv('c', { projectId: 'p2' }),
      ],
      { a: live('a') },
    );
    const l = layout([project('p1'), project('p2')]);
    const p1 = l.groups.find((g) => g.key === 'project:p1');
    expect(p1).toMatchObject({ running: 1, news: 1 });
    expect(l.groups.find((g) => g.key === 'project:p2')).toMatchObject({ running: 0, news: 0 });
    expect(l.working).toBe(1);
    expect(aggregate(p1 as NonNullable<typeof p1>)).toBe('1 running, 1 new');
  });

  it('counts running conversations the way the top bar does: a held send counts, two turns of one conversation do not add up', () => {
    seed([conv('a'), conv('b'), conv('c')], { a: live('a'), b: live('b') });
    useChatStore.setState({
      heldSends: { c: { text: 'next', since: now - 1_000, retryAt: null, attempts: 0 } },
    });
    const l = layout(null);
    // Two answering and one waiting for a slot: the capsule, the board and this badge say three.
    expect(l.working).toBe(3);
    const [, running] = laneCountsKey(useChatStore.getState(), false).split('.').map(Number);
    expect(l.working).toBe(running);
  });

  it('says how many of a group sit in the strip, so an emptied group is not called empty', () => {
    seed([
      conv('a', {
        projectId: 'p1',
        messages: [
          { id: 'u1', role: 'user', text: 'q', at: now - 10_000 },
          assistant({
            trace: [
              {
                id: 'q',
                at: now - 6_000,
                kind: 'question',
                question: { question: 'Which?', options: [] },
              },
            ],
          }),
        ],
      }),
    ]);
    const l = layout([project('p1')]);
    expect(l.groups.find((g) => g.key === 'project:p1')).toMatchObject({ ids: [], hoisted: 1 });
  });

  it('searches within the same arrangement and counts the matches', () => {
    seed([conv('a', { projectId: 'p1' }), conv('b', { projectId: 'p1' })]);
    const l = layout([project('p1')], 'question b');
    expect(ids(l, 'project:p1')).toEqual(['b']);
    expect(l.matches).toBe(1);
  });
});

describe('the layout as one string', () => {
  it('does not change when a token arrives', () => {
    seed([conv('a', { projectId: 'p1' })], { a: live('a') });
    const state = (): string =>
      sidebarLayoutKey(useChatStore.getState(), '', true, [project('p1')]);
    const before = state();
    useChatStore.getState().appendTokens('a', 'a1', 'more words');
    expect(state()).toBe(before);
    expect(parseSidebarLayout(before).groups[0]?.ids).toEqual(['a']);
  });
});

describe('aggregate', () => {
  it('names only what is non-zero, in the order a person acts on it', () => {
    expect(aggregate({ running: 0, news: 0 })).toBe('');
    expect(aggregate({ running: 2, news: 3 })).toBe('2 running, 3 new');
    expect(aggregate({ running: 0, news: 1 })).toBe('1 new');
  });
});
