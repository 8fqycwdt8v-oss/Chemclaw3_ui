/**
 * What the activity board shows: one card per project, each with four lanes — needs you, running,
 * finished today, failed — built from the same status model as the sidebar, plus whatever the
 * account-wide snapshot adds (turns running in another tab, a run's kind and plan step). Pure over
 * the store and the snapshot, so the board only renders it.
 */

import type { Activity, ActivityJob } from '../api/activity.ts';
import type { Project } from '../api/projects.ts';
import type { ChatState } from './chatStore.ts';
import {
  conversationStatus,
  statusContext,
  type ConversationStatus,
} from './conversationStatus.ts';
import { firstLine, summaryLine } from './notifyEvents.ts';
import { planPosition } from './turnActivity.ts';
import { activityAt } from './turns.ts';
import type { AssistantMessage, Conversation } from './types.ts';

export type Lane = 'needs' | 'running' | 'finished' | 'failed';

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
  runs: { jobId: string; kind: string; planStep: string | null; startedAt: number }[];
  /** Running in another tab or device: the snapshot says so, this browser does not hold the turn. */
  elsewhere: boolean;
}

export interface BoardCard {
  key: string;
  name: string;
  project: Project | null;
  lanes: Record<Lane, BoardItem[]>;
}

export const startOfDay = (now: number): number => new Date(now).setHours(0, 0, 0, 0);

const newestAssistant = (conv: Conversation): AssistantMessage | undefined => {
  for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
    const m = conv.messages[i];
    if (m?.role === 'assistant') return m;
  }
  return undefined;
};

const RUNNING = new Set(['answering', 'in_line', 'calculating']);

export function boardModel(
  s: ChatState,
  projects: readonly Project[] | null,
  activity: Activity | null,
  now: number,
): BoardCard[] {
  const today = startOfDay(now);
  const live = new Map<string, ActivityJob[]>();
  for (const job of activity?.jobs ?? []) {
    if (!job.running) continue;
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
        lanes: { needs: [], running: [], finished: [], failed: [] },
      };
      cards.set(key, c);
    }
    return c;
  };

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

    let lane: Lane | null = null;
    if (status.state === 'needs_you') lane = 'needs';
    else if (status.state === 'failed' || status.state === 'interrupted') lane = 'failed';
    else if (RUNNING.has(status.state) || elsewhere || runs.length > 0) lane = 'running';
    else if (status.state === 'unread') lane = 'finished';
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
    card(project).lanes[lane].push({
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
    });
  }

  for (const c of cards.values()) {
    // Finished: what is new first; the lane arrives newest first already.
    c.lanes.finished.sort((a, b) => Number(b.unread) - Number(a.unread));
  }
  // Projects in their own order, then the rest.
  const order = [
    ...(projects ?? []).filter((p) => !p.archived).map((p) => `project:${p.id}`),
    'none',
  ];
  return order.flatMap((key) => {
    const c = cards.get(key);
    return c ? [c] : [];
  });
}

/** Totals across all cards, for the page's summary line. */
export function boardTotals(cards: readonly BoardCard[]): Record<Lane, number> {
  const totals: Record<Lane, number> = { needs: 0, running: 0, finished: 0, failed: 0 };
  for (const c of cards)
    for (const lane of Object.keys(totals) as Lane[]) totals[lane] += c.lanes[lane].length;
  return totals;
}
