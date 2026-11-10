/**
 * What the overview lists: every conversation this browser holds, with its status (the one
 * taxonomy of `conversationStatus`, not a second reading of it), where it is filed, and whether it
 * is someone else's, plus the filters over that list and their counts.
 *
 * The list is what this browser holds, which is the service's newest sessions (paged) and each
 * active project's first page, so the counts are counts of that and are labelled so by the screen.
 * Conversations of archived projects are only here once opened or listed: the project pages that
 * fill the list are read for active projects only.
 */

import type { Project, ProjectColor } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import {
  conversationStatus,
  laneOf,
  statusContext,
  type ConversationStatus,
} from './conversationStatus.ts';
import { activityAt } from './turns.ts';

export type RowFilter = 'all' | 'mine' | 'shared' | 'needs' | 'running' | 'archived';

export const FILTERS: readonly { key: RowFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'mine', label: 'Mine' },
  { key: 'shared', label: 'Shared with me' },
  { key: 'needs', label: 'Needs you' },
  { key: 'running', label: 'Running' },
  { key: 'archived', label: 'Archived' },
];

export interface OverviewRow {
  id: string;
  sessionId: string | null;
  title: string;
  status: ConversationStatus;
  project: { id: string; name: string; color: ProjectColor; archived: boolean } | null;
  /** Somebody else's conversation this person is a member of. */
  shared: boolean;
  /** Its owner, when shared and the service named one. */
  owner: string | null;
  /** When the person last did something here, for ordering and "updated". */
  at: number;
}

/** A blank conversation nobody has written in is not work, so it is not listed. */
const isBlank = (messages: readonly unknown[], origin: string): boolean =>
  messages.length === 0 && origin === 'local';

export function overviewRows(s: ChatState, projects: readonly Project[] | null): OverviewRow[] {
  const byId = new Map((projects ?? []).map((p) => [p.id, p]));
  const rows: OverviewRow[] = [];
  for (const id of s.order) {
    const conv = s.conversations[id];
    if (!conv || isBlank(conv.messages, conv.sessionOrigin)) continue;
    const project = projects && conv.projectId ? byId.get(conv.projectId) : undefined;
    rows.push({
      id,
      sessionId: conv.sessionId,
      title: conv.title,
      // Not "viewing": the overview is not a conversation, so nothing here is already looked at.
      status: conversationStatus(conv, statusContext(s, id, false)),
      project: project
        ? { id: project.id, name: project.name, color: project.color, archived: project.archived }
        : null,
      shared: Boolean(conv.membership),
      owner: conv.membership?.owner ?? null,
      at: activityAt(conv),
    });
  }
  return rows.sort((a, b) => b.at - a.at);
}

const matches = (row: OverviewRow, filter: RowFilter): boolean => {
  switch (filter) {
    case 'all':
      return true;
    case 'mine':
      return !row.shared;
    case 'shared':
      return row.shared;
    case 'needs':
      return laneOf(row.status.state) === 'needs';
    case 'running':
      return laneOf(row.status.state) === 'running';
    case 'archived':
      return row.project?.archived === true;
  }
};

/** Rows under a filter and a text, the text matching a title or a project name. */
export function filterRows(
  rows: readonly OverviewRow[],
  filter: RowFilter,
  text = '',
): OverviewRow[] {
  const needle = text.trim().toLowerCase();
  return rows.filter(
    (r) =>
      matches(r, filter) &&
      (!needle ||
        r.title.toLowerCase().includes(needle) ||
        (r.project?.name.toLowerCase().includes(needle) ?? false)),
  );
}

/** How many rows each filter holds, over the whole list (the text does not change a count). */
export function countRows(rows: readonly OverviewRow[]): Record<RowFilter, number> {
  const counts: Record<RowFilter, number> = {
    all: 0,
    mine: 0,
    shared: 0,
    needs: 0,
    running: 0,
    archived: 0,
  };
  for (const row of rows) {
    for (const { key } of FILTERS) if (matches(row, key)) counts[key] += 1;
  }
  return counts;
}

export interface RowGroup {
  key: string;
  name: string;
  project: OverviewRow['project'];
  rows: OverviewRow[];
}

/**
 * Rows grouped by project, in the order the service lists the projects, then archived ones, then
 * "No project" last. `projects` null (the service has none): a single group.
 */
export function groupRows(
  rows: readonly OverviewRow[],
  projects: readonly Project[] | null,
): RowGroup[] {
  if (!projects)
    return rows.length
      ? [{ key: 'all', name: 'All conversations', project: null, rows: [...rows] }]
      : [];
  const groups = new Map<string, RowGroup>();
  for (const row of rows) {
    const key = row.project ? `project:${row.project.id}` : 'none';
    const group = groups.get(key) ?? {
      key,
      name: row.project ? row.project.name : 'No project',
      project: row.project,
      rows: [],
    };
    group.rows.push(row);
    groups.set(key, group);
  }
  const rank = (g: RowGroup): number => {
    if (!g.project) return 1e9;
    const index = projects.findIndex((p) => p.id === g.project?.id);
    return (g.project.archived ? 1e6 : 0) + (index < 0 ? 1e5 : index);
  };
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}
