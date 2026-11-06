/** The overview's list: which conversations it holds, the filters over them and their counts. */

import { beforeEach, describe, expect, it } from 'vitest';
import { useChatStore } from '../src/state/chatStore.ts';
import { resetProjects } from '../src/state/projects.ts';
import { countRows, filterRows, groupRows, overviewRows } from '../src/state/overviewModel.ts';
import type { Conversation } from '../src/state/types.ts';

const now = Date.now();
const projects = [
  { id: 'p1', name: 'Suzuki', color: 'teal' as const, archived: false },
  { id: 'p2', name: 'Old screen', color: 'rose' as const, archived: true },
];

const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id,
  sessionId: id.padEnd(32, '0'),
  sessionOrigin: 'server',
  title: `Title ${id}`,
  createdAt: 0,
  updatedAt: now,
  lastViewedAt: now,
  lastActivityAt: now,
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
  });
};

beforeEach(() => {
  resetProjects();
});

describe('overview rows', () => {
  it('lists written-in and server conversations but not blank local ones', () => {
    seed([
      conv('a'),
      conv('b', { sessionOrigin: 'local' }),
      conv('c', {
        sessionOrigin: 'local',
        messages: [{ id: 'u', role: 'user', text: 'q', at: now }],
      }),
    ]);
    expect(
      overviewRows(useChatStore.getState(), projects)
        .map((r) => r.id)
        .sort(),
    ).toEqual(['a', 'c']);
  });

  it('counts and filters mine, shared and archived, and the text narrows without changing counts', () => {
    seed([
      conv('a', { projectId: 'p1', lastActivityAt: now - 1 }),
      conv('b', { membership: { owner: 'anna' }, lastActivityAt: now - 2 }),
      conv('c', { projectId: 'p2', lastActivityAt: now - 3 }),
    ]);
    const rows = overviewRows(useChatStore.getState(), projects);
    expect(countRows(rows)).toMatchObject({ all: 3, mine: 2, shared: 1, archived: 1, needs: 0 });
    expect(filterRows(rows, 'shared').map((r) => r.id)).toEqual(['b']);
    expect(filterRows(rows, 'archived').map((r) => r.id)).toEqual(['c']);
    expect(filterRows(rows, 'all', 'suzuki').map((r) => r.id)).toEqual(['a']);
    expect(rows.find((r) => r.id === 'b')?.owner).toBe('anna');
  });

  it('groups by project in the service order, archived after, no project last', () => {
    seed([conv('a'), conv('c', { projectId: 'p2' }), conv('b', { projectId: 'p1' })]);
    const groups = groupRows(overviewRows(useChatStore.getState(), projects), projects);
    expect(groups.map((g) => g.name)).toEqual(['Suzuki', 'Old screen', 'No project']);
  });

  it('is one group when the service has no projects', () => {
    seed([conv('a'), conv('b')]);
    const groups = groupRows(overviewRows(useChatStore.getState(), null), null);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.name).toBe('All conversations');
  });
});
