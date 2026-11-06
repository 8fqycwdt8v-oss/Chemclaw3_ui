/**
 * What the sidebar shows and in which order: a "Needs you" strip (the `needs` lane of
 * `conversationStatus.ts`), then the conversations grouped by project (when the service has
 * projects), "No project", and "Shared with me".
 *
 * Built in one pass over the conversations per store write, because the strip, each group's
 * aggregate and the running count all read every conversation's status. The result is one string
 * (`sidebarLayoutKey`), so a token flush that changes nothing here re-renders nothing; decode it
 * with `parseSidebarLayout`.
 */

import type { Project } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import { conversationStatus, laneOf, statusContext } from './conversationStatus.ts';
import { visibleConversationIds } from './search.ts';

export const NO_PROJECT = 'none';
export const SHARED = 'shared';

export interface SidebarGroup {
  /** `project:<id>`, `none` or `shared`. */
  key: string;
  projectId: string | null;
  /** The project is archived: its conversations stay in it, listed under "Archived projects". */
  archived?: true;
  ids: string[];
  /**
   * Members of `ids` that are working, need the person, or hold news. Only the rows the group
   * lists: one lifted into the strip counts there, not here.
   */
  running: number;
  news: number;
  /** Members of this group that sit in the "Needs you" strip instead of in `ids`. */
  hoisted: number;
}

export interface SidebarLayout {
  strip: string[];
  groups: SidebarGroup[];
  /** Conversations matching the search, whatever group they are in. */
  matches: number;
  /** Conversations in the `running` lane, the number the capsule and the board give, for the footer link. */
  working: number;
}

export const projectGroupKey = (projectId: string): string => `project:${projectId}`;

export function sidebarLayout(
  s: ChatState,
  needle: string,
  viewing: boolean,
  projects: readonly Project[] | null,
): SidebarLayout {
  const visible = visibleConversationIds(s, needle);
  const active = projects?.filter((p) => !p.archived) ?? [];
  const activeIds = new Set(active.map((p) => p.id));
  const archivedIds = new Set(projects?.filter((p) => p.archived).map((p) => p.id));
  const groups = new Map<string, SidebarGroup>();
  const group = (key: string, projectId: string | null): SidebarGroup => {
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        projectId,
        ...(projectId && archivedIds.has(projectId) ? { archived: true as const } : {}),
        ids: [],
        running: 0,
        news: 0,
        hoisted: 0,
      };
      groups.set(key, g);
    }
    return g;
  };
  for (const p of active) group(projectGroupKey(p.id), p.id);
  group(NO_PROJECT, null);

  const strip: string[] = [];
  let working = 0;
  const placed = (id: string): { key: string; projectId: string | null } | null => {
    const conv = s.conversations[id];
    if (!conv) return null;
    // Archiving a project parks it, it does not unfile its conversations: they stay in its group.
    const projectId =
      projects &&
      conv.projectId &&
      (activeIds.has(conv.projectId) || archivedIds.has(conv.projectId))
        ? conv.projectId
        : null;
    return {
      projectId,
      key: projectId ? projectGroupKey(projectId) : conv.membership ? SHARED : NO_PROJECT,
    };
  };
  // One status per conversation per write, in the store's own order (for the global count); the
  // visible list is newest first, so each group keeps that order when it is filled below.
  const states = new Map<string, { lane: string | null; running: boolean }>();
  for (const id of s.order) {
    const conv = s.conversations[id];
    if (!conv) continue;
    const status = conversationStatus(conv, statusContext(s, id, viewing));
    const lane = laneOf(status.state);
    states.set(id, { lane, running: lane === 'running' || status.runningJobs > 0 });
    if (lane === 'running') working += 1;
  }
  for (const id of visible) {
    const where = placed(id);
    if (!where) continue;
    const state = states.get(id);
    if (state?.lane === 'needs') {
      strip.push(id);
      if (where.projectId) group(where.key, where.projectId).hoisted += 1;
      continue;
    }
    const g = group(where.key, where.projectId);
    g.ids.push(id);
    if (state?.running) g.running += 1;
    if (state?.lane === 'new') g.news += 1;
  }

  const ordered = [
    ...active.map((p) => groups.get(projectGroupKey(p.id))),
    groups.get(NO_PROJECT),
    groups.get(SHARED),
    // Only those that hold something to show.
    ...[...groups.values()].filter((g) => g.archived),
  ].filter((g): g is SidebarGroup => g !== undefined);
  return { strip, groups: ordered, matches: visible.length, working };
}

export const sidebarLayoutKey = (
  s: ChatState,
  needle: string,
  viewing: boolean,
  projects: readonly Project[] | null,
): string => JSON.stringify(sidebarLayout(s, needle, viewing, projects));

export const parseSidebarLayout = (key: string): SidebarLayout => JSON.parse(key) as SidebarLayout;
