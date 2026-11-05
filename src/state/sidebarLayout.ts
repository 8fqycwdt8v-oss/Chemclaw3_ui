/**
 * What the sidebar shows and in which order: a "Needs you" strip, then the conversations grouped by
 * project (when the service has projects), "No project", and "Shared with me".
 *
 * Built in one pass over the conversations per store write, because the strip, each group's
 * aggregate and the running count all read every conversation's status. The result is one string
 * (`sidebarLayoutKey`), so a token flush that changes nothing here re-renders nothing; decode it
 * with `parseSidebarLayout`.
 */

import type { Project } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import { conversationStatus, statusContext } from './conversationStatus.ts';
import { visibleConversationIds } from './search.ts';

export const NO_PROJECT = 'none';
export const SHARED = 'shared';

export interface SidebarGroup {
  /** `project:<id>`, `none` or `shared`. */
  key: string;
  projectId: string | null;
  ids: string[];
  /** Members that are working, need the person, or hold news; counted before the strip lifts any out. */
  running: number;
  needs: number;
  news: number;
}

export interface SidebarLayout {
  strip: string[];
  groups: SidebarGroup[];
  /** Conversations matching the search, whatever group they are in. */
  matches: number;
  /** Answers and calculations running anywhere, for the footer link. */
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
  const shown = new Set(visible);
  const active = projects?.filter((p) => !p.archived) ?? [];
  const activeIds = new Set(active.map((p) => p.id));
  const groups = new Map<string, SidebarGroup>();
  const group = (key: string, projectId: string | null): SidebarGroup => {
    let g = groups.get(key);
    if (!g) {
      g = { key, projectId, ids: [], running: 0, needs: 0, news: 0 };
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
    const projectId =
      projects && conv.projectId && activeIds.has(conv.projectId) ? conv.projectId : null;
    return {
      projectId,
      key: projectId ? projectGroupKey(projectId) : conv.membership ? SHARED : NO_PROJECT,
    };
  };
  // One status per conversation per write, in the store's own order (for the global count); the
  // visible list is newest first, so each group keeps that order when it is filled below.
  const states = new Map<string, string>();
  for (const id of s.order) {
    const conv = s.conversations[id];
    if (!conv) continue;
    const status = conversationStatus(conv, statusContext(s, id, viewing));
    states.set(id, status.state);
    working += (s.turns[id] ? 1 : 0) + status.runningJobs;
    const where = shown.has(id) ? placed(id) : null;
    if (!where) continue;
    const g = group(where.key, where.projectId);
    if (['answering', 'in_line', 'calculating'].includes(status.state) || status.runningJobs > 0) {
      g.running += 1;
    }
    if (status.state === 'needs_you' || status.state === 'failed') g.needs += 1;
    else if (status.state === 'unread') g.news += 1;
  }
  for (const id of visible) {
    const where = placed(id);
    if (!where) continue;
    const state = states.get(id);
    if (state === 'needs_you' || state === 'failed') strip.push(id);
    else group(where.key, where.projectId).ids.push(id);
  }

  const ordered = [
    ...active.map((p) => groups.get(projectGroupKey(p.id))),
    groups.get(NO_PROJECT),
    groups.get(SHARED),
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
