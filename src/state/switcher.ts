/**
 * What the quick switcher lists for what was typed: conversations ranked by a fuzzy match on title
 * and project, then by what was said in them; the filters `is:running`, `is:new` and `is:needs`
 * (the lanes of `conversationStatus.ts`) and `@project` narrow by state and project instead of
 * matching text, so a plain word like "new" still searches titles; a few actions follow. Pure over
 * the store, so the dialog only renders it.
 */

import type { Project } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import {
  conversationStatus,
  laneOf,
  statusContext,
  type ConversationStatus,
} from './conversationStatus.ts';
import { haystack } from './search.ts';
import { activityAt } from './turns.ts';

export interface ParsedQuery {
  /** Words to match against title, project and text. */
  words: string[];
  running: boolean;
  fresh: boolean;
  needs: boolean;
  /** The text after `@`, lowercased; `null` without one. */
  project: string | null;
}

export function parseQuery(query: string): ParsedQuery {
  const parsed: ParsedQuery = {
    words: [],
    running: false,
    fresh: false,
    needs: false,
    project: null,
  };
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    if (word === 'is:running') parsed.running = true;
    else if (word === 'is:new') parsed.fresh = true;
    else if (word === 'is:needs') parsed.needs = true;
    else if (word.startsWith('@')) parsed.project = word.slice(1);
    else parsed.words.push(word);
  }
  return parsed;
}

/**
 * How well `needle` matches `text` (both lowercased): 0 for no match, then subsequence < inside a
 * word < start of a word < start of the text.
 */
export function fuzzyScore(needle: string, text: string): number {
  if (!needle) return 1;
  const at = text.indexOf(needle);
  if (at === 0) return 100;
  if (at > 0) return /[^\p{L}\p{N}]/u.test(text.charAt(at - 1)) ? 80 : 60;
  let from = 0;
  let gaps = 0;
  for (const ch of needle) {
    const next = text.indexOf(ch, from);
    if (next < 0) return 0;
    gaps += next - from;
    from = next + 1;
  }
  return Math.max(1, 40 - gaps);
}

/**
 * Where `words` hit `text`, as `[start, end)` pairs for highlighting: a word as typed where it
 * occurs, else the letters a fuzzy match used. Both lowercased copies share the text's indices.
 */
export function matchRanges(words: readonly string[], text: string): [number, number][] {
  const lower = text.toLowerCase();
  const marked: [number, number][] = [];
  for (const word of words) {
    if (!word) continue;
    const at = lower.indexOf(word);
    if (at >= 0) {
      marked.push([at, at + word.length]);
      continue;
    }
    let from = 0;
    const letters: [number, number][] = [];
    for (const ch of word) {
      const next = lower.indexOf(ch, from);
      if (next < 0) {
        letters.length = 0;
        break;
      }
      letters.push([next, next + ch.length]);
      from = next + ch.length;
    }
    marked.push(...letters);
  }
  marked.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of marked) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

export interface Hit {
  id: string;
  title: string;
  /** Where the typed words hit the title, for highlighting. */
  marks: [number, number][];
  project: Project | null;
  status: ConversationStatus;
}

/** Lower comes first: what needs the person, then news, then work in flight, then the rest. */
const URGENCY: Record<string, number> = { needs: 0, new: 1, running: 2 };
const urgency = (status: ConversationStatus): number =>
  URGENCY[laneOf(status.state) ?? ''] ?? (status.runningJobs > 0 ? 2 : 3);

export const MAX_HITS = 40;

export function rankConversations(
  s: ChatState,
  query: ParsedQuery,
  projects: readonly Project[] | null,
  viewing: boolean,
): Hit[] {
  const byId = new Map((projects ?? []).map((p) => [p.id, p]));
  const scored: { hit: Hit; score: number; at: number }[] = [];
  for (const id of s.order) {
    const conv = s.conversations[id];
    if (!conv) continue;
    const status = conversationStatus(conv, statusContext(s, id, viewing));
    const project = conv.projectId ? (byId.get(conv.projectId) ?? null) : null;
    const lane = laneOf(status.state);
    if (query.running && lane !== 'running' && status.runningJobs === 0) continue;
    if (query.fresh && lane !== 'new') continue;
    if (query.needs && lane !== 'needs') continue;
    if (query.project !== null) {
      if (!project || fuzzyScore(query.project, project.name.toLowerCase()) === 0) continue;
    }
    const label = `${conv.title} ${project?.name ?? ''}`.toLowerCase();
    let score = 1;
    let found = true;
    for (const word of query.words) {
      const direct = fuzzyScore(word, label);
      // Said inside the conversation: found, but below any title match.
      const said = direct === 0 && haystack(conv).includes(word) ? 5 : 0;
      if (direct + said === 0) {
        found = false;
        break;
      }
      score += direct + said;
    }
    if (!found) continue;
    scored.push({
      hit: { id, title: conv.title, marks: matchRanges(query.words, conv.title), project, status },
      score,
      at: activityAt(conv),
    });
  }
  const typed = query.words.length > 0;
  // A better match first when words were typed; then what needs the person, then the newest.
  scored.sort((a, b) =>
    typed && a.score !== b.score
      ? b.score - a.score
      : urgency(a.hit.status) - urgency(b.hit.status) || b.at - a.at,
  );
  return scored.slice(0, MAX_HITS).map((x) => x.hit);
}

export type Item =
  | { kind: 'new'; label: string }
  | { kind: 'conversation'; hit: Hit }
  | { kind: 'action'; id: string; label: string; hint: string }
  | { kind: 'project'; projectId: string | null; project: Project | null; label: string };

/** What identifies an option across a re-rank: the highlight follows it, never its position. */
export const itemKey = (item: Item): string =>
  item.kind === 'new'
    ? 'new'
    : item.kind === 'conversation'
      ? `c:${item.hit.id}`
      : item.kind === 'action'
        ? `a:${item.id}`
        : `p:${item.projectId ?? ''}`;

export interface SwitcherContext {
  projects: readonly Project[] | null;
  viewing: boolean;
  /** The project the new conversation would be filed in. */
  currentProject: Project | null;
}

/** The root list: new conversation first (so Mod+K, Enter is the old shortcut), results, actions. */
export function rootItems(s: ChatState, text: string, ctx: SwitcherContext): Item[] {
  const query = parseQuery(text);
  const items: Item[] = [];
  const filtered = query.running || query.fresh || query.needs || query.project !== null;
  const typed = query.words.join(' ');
  const fresh: Item = {
    kind: 'new',
    label: ctx.currentProject
      ? `New conversation in ${ctx.currentProject.name}`
      : 'New conversation',
  };
  // First when nothing is typed, so Mod+K then Enter is the old shortcut; once words are typed
  // the best match leads and a new conversation stays one step down.
  if (!filtered && !typed) items.push(fresh);
  for (const hit of rankConversations(s, query, ctx.projects, ctx.viewing)) {
    items.push({ kind: 'conversation', hit });
  }
  if (!filtered && typed) items.push(fresh);
  if (!filtered) {
    const actions: Item[] = [
      {
        kind: 'action',
        id: 'activity',
        label: 'Open Activity',
        hint: 'What is running and waiting',
      },
      {
        kind: 'action',
        id: 'jobs',
        label: 'Open durable runs',
        hint: 'Calculations and their results',
      },
    ];
    const active = s.activeId ? s.conversations[s.activeId] : undefined;
    if (active && ctx.projects) {
      actions.push({
        kind: 'action',
        id: `move:${active.id}`,
        label: `Move “${active.title}” to a project…`,
        hint: 'File the open conversation',
      });
    }
    // Typed text that names a project offers to go there: its most pressing conversation.
    if (typed && ctx.projects) {
      for (const p of ctx.projects.filter((x) => !x.archived)) {
        if (fuzzyScore(typed, p.name.toLowerCase()) > 0) {
          actions.push({
            kind: 'action',
            id: `project:${p.id}`,
            label: `Go to project ${p.name}`,
            hint: 'Its most pressing conversation',
          });
        }
      }
    }
    for (const id of Object.keys(s.turns).slice(0, 4)) {
      const title = s.conversations[id]?.title;
      if (title) {
        actions.push({
          kind: 'action',
          id: `stop:${id}`,
          label: `Stop the answer in “${title}”`,
          hint: 'Ends the running answer',
        });
      }
    }
    // With text typed, an action shows only if the text names it.
    items.push(
      ...actions.filter(
        (a) => !typed || a.kind !== 'action' || fuzzyScore(typed, a.label.toLowerCase()) > 0,
      ),
    );
  }
  return items;
}

/** Choosing where to file a conversation: "No project" and each active project. */
export function projectItems(text: string, projects: readonly Project[]): Item[] {
  const needle = text.trim().toLowerCase();
  const items: Item[] = [
    { kind: 'project', projectId: null, project: null, label: 'No project' },
    ...projects
      .filter((p) => !p.archived)
      .map((p): Item => ({ kind: 'project', projectId: p.id, project: p, label: p.name })),
  ];
  return items.filter((i) => i.kind !== 'project' || fuzzyScore(needle, i.label.toLowerCase()) > 0);
}
