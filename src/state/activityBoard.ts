/**
 * What the activity board shows, as triage: what needs the person (across every project), what
 * finished while they were away, then one card per project with what is running and what finished
 * today, the most pressing project first. Built from the same status model and lanes as the sidebar
 * (`conversationStatus.ts`: needs = a question, a decision, a failure, an interrupted answer), plus
 * whatever the account-wide snapshot adds (turns running in another tab, a run's kind and plan
 * step). Pure over the store and the snapshot, so the board only renders it.
 */

import type { Activity, ActivityJob } from '../api/activity.ts';
import type { Project, ProjectColor } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import {
  conversationStatus,
  laneOf,
  statusContext,
  type ConversationStatus,
} from './conversationStatus.ts';
import { firstLine, summaryLine } from './notifyEvents.ts';
import { planPosition } from './turnActivity.ts';
import { activityAt } from './turns.ts';
import type { AssistantMessage, Conversation } from './types.ts';

/** `needs` and `away` are the board's own sections; a card holds the other two. */
export type Lane = 'needs' | 'running' | 'finished';
export type CardLane = 'running' | 'finished';

export interface BoardItem {
  /** The conversation it opens. */
  id: string;
  title: string;
  lane: Lane;
  status: ConversationStatus;
  /** "Step 3 of 5 — Optimise geometry", while a plan is under way. */
  step: string | null;
  /** For finished work: what came out, in a line. */
  summary: string;
  /** Finished and not yet looked at. */
  unread: boolean;
  /** Runs the snapshot lists for this conversation's session, open ones only. */
  runs: { jobId: string; kind: string; planStep: string | null; startedAt: number | null }[];
  /** Running in another tab or device: the snapshot says so, this browser does not hold the turn. */
  elsewhere: boolean;
  /** The project it is filed in, so a row lifted out of its card still says whose it is. */
  project: { name: string; color: ProjectColor } | null;
  /**
   * Set when what the person owes is a decision on a plan (not a question or a failure): the plan
   * as the conversation's own card holds it, so the decision made from here binds to the same
   * revision. Nothing here is a decision itself; `BoardDecision` shows the conversation's card.
   */
  plan: BoardPlan | null;
}

export interface BoardPlan {
  sessionId: string | null;
  todos: string[] | null;
  hash: string | null;
  scope: string[] | null;
  /** Absent: the plan streamed into this browser's own turn. `null`: the session owner's. */
  author?: string | null;
}

export interface BoardCard {
  key: string;
  name: string;
  project: Project | null;
  lanes: Record<CardLane, BoardItem[]>;
}

export interface BoardModel {
  /** Everything that needs the person, whatever project: failures and questions first. */
  needs: BoardItem[];
  /** Results nobody has looked at yet, newest first. */
  away: BoardItem[];
  /** Projects with work in flight or finished today, most pressing first. */
  cards: BoardCard[];
}

export const startOfDay = (now: number): number => new Date(now).setHours(0, 0, 0, 0);

const newestAssistant = (conv: Conversation): AssistantMessage | undefined => {
  for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
    const m = conv.messages[i];
    if (m?.role === 'assistant') return m;
  }
  return undefined;
};

/** Lower is more pressing within the needs section. */
const NEEDS_ORDER: Record<string, number> = { needs_you: 0, failed: 1, interrupted: 2 };

export function boardModel(
  s: ChatState,
  projects: readonly Project[] | null,
  activity: Activity | null,
  now: number,
): BoardModel {
  const today = startOfDay(now);
  const live = new Map<string, ActivityJob[]>();
  for (const job of activity?.jobs ?? []) {
    // A question waiting on the person is listed with the runs but is not one.
    if (!job.running || job.kind === 'awaiting') continue;
    live.set(job.sessionId, [...(live.get(job.sessionId) ?? []), job]);
  }
  const turnElsewhere = new Set(
    (activity?.sessions ?? []).filter((x) => x.turnRunning).map((x) => x.sessionId),
  );
  const byProject = new Map((projects ?? []).filter((p) => !p.archived).map((p) => [p.id, p]));

  const cards = new Map<string, BoardCard>();
  const card = (project: Project | null): BoardCard => {
    const key = project ? `project:${project.id}` : 'none';
    let c = cards.get(key);
    if (!c) {
      c = {
        key,
        name: project ? project.name : projects ? 'No project' : 'All conversations',
        project,
        lanes: { running: [], finished: [] },
      };
      cards.set(key, c);
    }
    return c;
  };

  const needs: BoardItem[] = [];
  const away: BoardItem[] = [];
  /** How many of each card's conversations need the person, for ordering the cards. */
  const pressing = new Map<string, number>();

  const ids = [...s.order].sort((a, b) => {
    const ca = s.conversations[a];
    const cb = s.conversations[b];
    return (cb ? activityAt(cb) : 0) - (ca ? activityAt(ca) : 0);
  });
  for (const id of ids) {
    const conv = s.conversations[id];
    if (!conv) continue;
    // The board is not a conversation, so nothing here counts as already looked at.
    const status = conversationStatus(conv, statusContext(s, id, false));
    const last = newestAssistant(conv);
    const runs = (conv.sessionId ? (live.get(conv.sessionId) ?? []) : []).map((j) => ({
      jobId: j.jobId,
      kind: j.kind,
      planStep: j.planStep,
      startedAt: j.startedAt,
    }));
    const elsewhere = Boolean(conv.sessionId && turnElsewhere.has(conv.sessionId) && !s.turns[id]);

    const stateLane = laneOf(status.state);
    let lane: Lane | null = null;
    if (stateLane === 'needs') lane = 'needs';
    else if (stateLane === 'running' || elsewhere || runs.length > 0) lane = 'running';
    else if (stateLane === 'new') lane = 'finished';
    else if (
      (last?.status === 'done' && (last.endedAt ?? 0) >= today) ||
      s.jobFeed.some(
        (j) => j.conversationId === id && j.event.type === 'job_completed' && j.receivedAt >= today,
      )
    ) {
      lane = 'finished';
    }
    if (!lane) continue;

    const position = last?.latestPlan ? planPosition(last.latestPlan) : null;
    const feed = s.jobFeed.find(
      (j) => j.conversationId === id && j.event.type === 'job_completed' && !j.dismissed,
    );
    const summary =
      lane === 'finished'
        ? (feed && feed.event.type === 'job_completed' ? summaryLine(feed.event.summary) : '') ||
          (last ? firstLine(last.finalText || last.streamedText) : '')
        : '';
    const projectId = conv.projectId;
    const project = projects && projectId ? (byProject.get(projectId) ?? null) : null;
    const item: BoardItem = {
      id,
      title: conv.title,
      lane,
      status,
      step:
        lane === 'running' && position
          ? `Step ${position.index} of ${position.total}: ${position.text}`
          : null,
      summary,
      unread: status.state === 'unread',
      runs,
      elsewhere,
      project: project ? { name: project.name, color: project.color } : null,
      plan:
        lane === 'needs' &&
        status.state === 'needs_you' &&
        last &&
        last.trace.some((e) => e.kind === 'approval_request') &&
        !last.trace.some((e) => e.kind === 'question')
          ? {
              sessionId: conv.sessionId,
              todos: last.latestPlan,
              hash: last.latestPlanHash,
              scope: last.latestPlanScope,
              ...(last.latestPlanAuthor !== undefined ? { author: last.latestPlanAuthor } : {}),
            }
          : null,
    };
    if (lane === 'needs') {
      needs.push(item);
      const key = project ? `project:${project.id}` : 'none';
      pressing.set(key, (pressing.get(key) ?? 0) + 1);
    } else if (item.unread) {
      away.push(item);
    } else {
      card(project).lanes[lane].push(item);
    }
  }

  needs.sort(
    (a, b) =>
      (NEEDS_ORDER[a.status.state] ?? 9) - (NEEDS_ORDER[b.status.state] ?? 9) ||
      (b.status.since ?? 0) - (a.status.since ?? 0),
  );
  away.sort((a, b) => (b.status.since ?? 0) - (a.status.since ?? 0));

  // Most pressing project first: what needs the person, then what is running, then the project
  // order the service lists them in.
  const order = [
    ...(projects ?? []).filter((p) => !p.archived).map((p) => `project:${p.id}`),
    'none',
  ];
  const ranked = order
    .flatMap((key, at) => {
      const c = cards.get(key);
      return c ? [{ c, at }] : [];
    })
    .sort(
      (a, b) =>
        (pressing.get(b.c.key) ?? 0) - (pressing.get(a.c.key) ?? 0) ||
        b.c.lanes.running.length - a.c.lanes.running.length ||
        a.at - b.at,
    );
  return { needs, away, cards: ranked.map((x) => x.c) };
}

/**
 * Totals across the board, for the page's summary line. `needs`, `running` and `fresh` are the
 * capsules' counts (`conversationStatus.ts`'s table); `finished` is only what was already looked
 * at today, so the two words never name the same conversations.
 */
export function boardTotals(model: BoardModel): Record<Lane | 'fresh', number> {
  const totals: Record<Lane | 'fresh', number> = {
    needs: model.needs.length,
    running: 0,
    fresh: model.away.length,
    finished: 0,
  };
  for (const c of model.cards) {
    totals.running += c.lanes.running.length;
    totals.finished += c.lanes.finished.length;
  }
  return totals;
}
