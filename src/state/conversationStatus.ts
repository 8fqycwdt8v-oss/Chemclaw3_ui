/**
 * What a conversation is doing for the person, as one state and one line, for every surface that
 * lists conversations: the state picks the glyph, `line` is the sentence under the title, `since`
 * is when the state began so the surface counts up with the shared ticker. Priority: needs you,
 * failed, answering, in line, calculating, unread, interrupted, idle; the open-run count is
 * reported whichever wins. The trace scan is cached per `messages` array, so only a streaming
 * conversation rescans per flush.
 */

import { turnActivity } from './turnActivity.ts';
import { planDecisionLock } from './planDecision.ts';
import { RECONCILE_WINDOW_MS } from './jobRules.ts';
import { heldLine } from './heldCopy.ts';
import { MAX_PARALLEL_TURNS, runningTurnCount, viewedAt } from './turns.ts';
import { knownJobsOf, remoteStateOf, useKnownJobs } from './knownJobs.ts';
import { closedBy } from './runs.ts';
import { outcomeOf } from '../../shared/events.ts';
import type { ChatState, JobFeedItem } from './chatStore.ts';
import type { AssistantMessage, ChatMessage, Conversation, HeldSend, LiveTurn } from './types.ts';

export type ConversationState =
  | 'needs_you'
  | 'failed'
  | 'answering'
  | 'in_line'
  | 'calculating'
  | 'unread'
  | 'stopped'
  | 'interrupted'
  | 'idle';

export interface ConversationStatus {
  state: ConversationState;
  /** Durable runs known to be open for this conversation, whichever state won. */
  runningJobs: number;
  /** The sentence under the title; empty when there is nothing to say. */
  line: string;
  /**
   * When the winning state began (epoch ms): the turn's start, the oldest open run's launch (so
   * "longest 1 h 12 m" is `now - since`), the moment a result arrived. `null` when it has no
   * beginning worth counting from.
   */
  since: number | null;
}

/** A run known to be open that is not (only) in a transcript: from the tracker or `/activity`. */
export interface KnownJob {
  jobId: string;
  startedAt: number;
}

export interface StatusContext {
  /** This conversation's running or followed turn. */
  turn: LiveTurn | undefined;
  /** A message of this conversation waiting for a free slot. */
  held: HeldSend | undefined;
  /** How many turns this browser has running, for what a held message says it waits on. */
  runningTurns?: number;
  /** Endings this browser has received; an ending here closes the run in any transcript. */
  jobFeed: readonly JobFeedItem[];
  /** The conversation is on screen and the tab visible: nothing in it is news. */
  viewing: boolean;
  /** Runs open for this conversation that the transcript does not show. */
  knownJobs?: readonly KnownJob[];
  /**
   * What the account's snapshot and user stream say of this conversation: a turn running in
   * another tab or on another device (this browser holds no `turn` for it), and questions waiting
   * on this person that no transcript shows.
   */
  remote?: { turnRunning: boolean; awaiting: number };
  /** Who is reading (the account id), to tell whose a plan decision is; unknown lets it through. */
  viewer?: string | null;
  now?: number;
}

/** What a trace scan finds. */
interface Scan {
  /** Runs launched in a transcript and never reported over, newest launch last. */
  openJobs: KnownJob[];
  /**
   * When a transcript row last reported each job over, so a feed or tracker entry cannot reopen
   * it, and a launch after that is not closed by it.
   */
  endedAt: Map<string, number>;
  /** The newest message is an assistant turn that asks the person a question. */
  asksQuestion: boolean;
  /** ... or puts a plan to them for a decision. */
  asksApproval: boolean;
  /** Time of the newest failed-run row in any transcript (the person's own stop is not one). */
  lastJobFailureAt: number;
  /** Time of the newest run the person stopped. */
  lastStoppedAt: number;
}

const scans = new WeakMap<readonly ChatMessage[], Scan>();

function scanMessages(messages: readonly ChatMessage[], now: number): Scan {
  const cached = scans.get(messages);
  if (cached) return cached;
  // One ordered pass: a launch after an ending is a later run of the same job, and is open.
  const open = new Map<string, KnownJob>();
  const ended = new Map<string, number>();
  let lastJobFailureAt = 0;
  let lastStoppedAt = 0;
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const entry of message.trace) {
      if (entry.kind === 'job_completed' && entry.job?.jobId) {
        ended.set(entry.job.jobId, entry.at);
        open.delete(entry.job.jobId);
      }
      if (entry.kind === 'job_failed' && entry.jobFailure?.jobId) {
        ended.set(entry.jobFailure.jobId, entry.at);
        open.delete(entry.jobFailure.jobId);
        if (entry.jobFailure.cancelled) lastStoppedAt = Math.max(lastStoppedAt, entry.at);
        else lastJobFailureAt = Math.max(lastJobFailureAt, entry.at);
      }
      // A pending question is listed with the runs but is not a calculation.
      if (
        entry.kind === 'job_started' &&
        entry.job?.jobId &&
        !entry.job.settled &&
        entry.job.kind !== 'awaiting'
      ) {
        // A launch older than the feed's retention is history, as in `awaitedJobs`.
        if (entry.at > now - RECONCILE_WINDOW_MS) {
          open.set(entry.job.jobId, { jobId: entry.job.jobId, startedAt: entry.at });
          ended.delete(entry.job.jobId);
        }
      }
    }
  }
  const last = messages.at(-1);
  const settled = last?.role === 'assistant' && last.status !== 'streaming';
  const asksQuestion = settled && last.trace.some((e) => e.kind === 'question');
  const asksApproval = settled && last.trace.some((e) => e.kind === 'approval_request');
  const scan: Scan = {
    openJobs: [...open.values()],
    endedAt: ended,
    asksQuestion,
    asksApproval,
    lastJobFailureAt,
    lastStoppedAt,
  };
  scans.set(messages, scan);
  return scan;
}

/** Whether a transcript shows a launched run with no ending, for ranking what to watch. */
export const hasOpenJobs = (conv: Conversation, now = Date.now()): boolean =>
  scanMessages(conv.messages, now).openJobs.length > 0;

const newestAssistant = (messages: readonly ChatMessage[]): AssistantMessage | undefined => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m?.role === 'assistant') return m;
  }
  return undefined;
};

/** Whether a feed item belongs to this conversation (by id, or by the session it names). */
const inConversation = (conv: Conversation, item: JobFeedItem): boolean =>
  item.conversationId === conv.id || (conv.sessionId != null && item.sessionId === conv.sessionId);

/** Feed items for this conversation that are news: received after it was last looked at. */
const newFeed = (conv: Conversation, feed: readonly JobFeedItem[]): JobFeedItem[] => {
  const viewed = viewedAt(conv);
  return feed.filter(
    (item) =>
      item.conversationId === conv.id &&
      !item.dismissed &&
      !item.seen &&
      item.receivedAt > viewed &&
      endingOf(item) !== 'cancelled',
  );
};

/** The newest run the person stopped here since it was last looked at, or 0. */
const stoppedSince = (
  conv: Conversation,
  feed: readonly JobFeedItem[],
  scanned: number,
): number => {
  const viewed = viewedAt(conv);
  let at = scanned > viewed ? scanned : 0;
  for (const item of feed) {
    if (
      item.conversationId === conv.id &&
      !item.dismissed &&
      item.receivedAt > viewed &&
      endingOf(item) === 'cancelled'
    )
      at = Math.max(at, item.receivedAt);
  }
  return at;
};

/**
 * When something that counts as news last happened here: the newest answer to end or run to
 * report. A primitive that moves only on such an event, for the effect that marks it viewed.
 */
export function newestEventAt(conv: Conversation, feed: readonly JobFeedItem[]): number {
  const last = newestAssistant(conv.messages);
  let at = last && last.status !== 'streaming' ? (last.endedAt ?? 0) : 0;
  for (const item of feed) {
    if (item.conversationId === conv.id && !item.dismissed) at = Math.max(at, item.receivedAt);
  }
  return at;
}

/**
 * How a feed item's run ended: a failure, a completion, the person's own stop, or an end the
 * service recorded no result for. Only the first is a failure.
 */
export const endingOf = (item: JobFeedItem): 'failed' | 'completed' | 'cancelled' | 'unknown' =>
  item.event.type === 'job_completed' ? 'completed' : outcomeOf(item.event);

/** Whose turn is running in a window this browser cannot stream. */
function remoteTurnLine(conv: Conversation): string {
  // In a shared conversation the turn may be a colleague's, not the person's other window.
  return conv.membership ? 'Being answered' : 'Answering in another window';
}

const countJobs = (n: number): string => `${n} ${n === 1 ? 'calculation' : 'calculations'}`;

export function conversationStatus(conv: Conversation, ctx: StatusContext): ConversationStatus {
  const now = ctx.now ?? Date.now();
  const scan = scanMessages(conv.messages, now);
  const last = newestAssistant(conv.messages);
  const viewed = viewedAt(conv);

  // Open runs: the transcript's, plus any the tracker or `/activity` knows of, less any this
  // browser has seen end.
  // An ending closes a run only if it was seen after the run began: one seen before was the
  // run's earlier launch, and the service may have started it again under the same id.
  const endedAt = new Map(scan.endedAt);
  for (const item of ctx.jobFeed) {
    if (!inConversation(conv, item)) continue;
    endedAt.set(item.event.job_id, Math.max(endedAt.get(item.event.job_id) ?? 0, item.receivedAt));
  }
  const open = new Map<string, KnownJob>();
  for (const job of [...scan.openJobs, ...(ctx.knownJobs ?? [])]) {
    if (closedBy(endedAt.get(job.jobId), job.startedAt)) continue;
    const held = open.get(job.jobId);
    if (!held || job.startedAt < held.startedAt) open.set(job.jobId, job);
  }
  const jobs = [...open.values()];
  // A start that is not a real time must not become "longest 20 000 d".
  const starts = jobs.map((j) => j.startedAt).filter((t) => Number.isFinite(t) && t > 0);
  const oldestJob = starts.length > 0 ? Math.min(...starts) : null;
  const result = (
    state: ConversationState,
    line: string,
    since: number | null,
  ): ConversationStatus => ({ state, runningJobs: jobs.length, line, since });

  // A plan only its author (or the owner) may decide is not waiting on someone else in a shared
  // conversation: the card tells them so, and the sidebar must not call it theirs.
  const mayDecide =
    scan.asksApproval &&
    planDecisionLock(last?.latestPlanAuthor, ctx.viewer ?? null, conv.membership) === null;
  if ((scan.asksQuestion || mayDecide) && !ctx.turn) {
    return result(
      'needs_you',
      // Not "Approve plan": that is the decision button's name, and a row must not answer to it.
      scan.asksQuestion ? 'Question for you' : 'Plan waits for your decision',
      last?.endedAt ?? null,
    );
  }
  // A held-open question the service names for this conversation (an `awaiting_answer` frame or
  // the review queue). It is the person's whichever tab asked it.
  if ((ctx.remote?.awaiting ?? 0) > 0 && !ctx.turn) {
    return result('needs_you', 'A calculation waits for your answer', null);
  }

  const news = ctx.viewing ? [] : newFeed(conv, ctx.jobFeed);
  const turnFailed =
    !ctx.viewing &&
    !ctx.turn &&
    last?.status === 'error' &&
    (last.endedAt ?? 0) > viewed &&
    last.error?.kind !== 'turn_interrupted';
  const jobFailed =
    !ctx.viewing &&
    (news.some((item) => endingOf(item) === 'failed') || scan.lastJobFailureAt > viewed);
  if (turnFailed || jobFailed) {
    const reason = turnFailed
      ? (last?.error?.message ?? 'The answer failed')
      : 'Calculation failed';
    return result('failed', reason, turnFailed ? (last?.endedAt ?? null) : null);
  }

  if (ctx.turn) {
    const message = last && last.id === ctx.turn.messageId ? last : undefined;
    // A turn that has produced nothing yet and sits in a queue is waiting, not answering.
    if (message && message.trace.length === 0 && !message.streamedText) {
      const waiting = turnActivity(message);
      if (waiting.kind === 'queued') return result('in_line', waiting.label, ctx.turn.startedAt);
    }
    const activity = message ? turnActivity(message) : null;
    const line = activity
      ? `${activity.label}${activity.detail ? ` · ${activity.detail}` : ''}`
      : 'Answering';
    return result('answering', line, ctx.turn.startedAt);
  }

  if (ctx.remote?.turnRunning) {
    // Another tab or device holds the turn: this browser cannot stream it, only say it is there.
    return result('answering', remoteTurnLine(conv), null);
  }

  if (ctx.held) {
    return result(
      'in_line',
      heldLine(ctx.held, ctx.runningTurns ?? MAX_PARALLEL_TURNS),
      ctx.held.since,
    );
  }

  if (jobs.length > 0) {
    // The longest run's age is `since`, counted up by the surface with the shared ticker: a
    // duration in this string would be stale the moment it was built.
    return result('calculating', countJobs(jobs.length), oldestJob);
  }

  if (!ctx.viewing) {
    const answered = last && last.status === 'done' && (last.endedAt ?? 0) > viewed;
    const finished = news.find((item) => endingOf(item) !== 'failed');
    if (answered || finished) {
      return result(
        'unread',
        answered
          ? 'Answer ready'
          : endingOf(finished as JobFeedItem) === 'unknown'
            ? 'Calculation ended — no result recorded'
            : 'Calculation finished',
        answered ? (last.endedAt ?? null) : (finished?.receivedAt ?? null),
      );
    }
  }

  if (!ctx.viewing) {
    const stoppedAt = stoppedSince(conv, ctx.jobFeed, scan.lastStoppedAt);
    if (stoppedAt > 0) return result('stopped', 'Calculation stopped', stoppedAt);
  }

  if (last?.interruptedByReload && !ctx.turn) {
    return result('interrupted', 'A reload cut it off — open to recover', last.endedAt ?? null);
  }

  return result('idle', '', null);
}

/**
 * ONE TAXONOMY. Every surface that sorts conversations by what they ask of the person reads it
 * from here, so they cannot disagree. A conversation is counted once, in the lane its winning
 * state (the priority above) puts it in; a conversation that needs the person and also has a run
 * open is in `needs`, and its open runs are still reported by `runningJobs`.
 *
 * | lane      | states                                  | what it counts       | words                 |
 * | --------- | --------------------------------------- | -------------------- | --------------------- |
 * | `needs`   | needs_you, failed, interrupted          | conversations        | "need you"            |
 * | `running` | answering, in_line, calculating         | conversations        | "running"             |
 * | `new`     | unread                                  | conversations        | "new" / "new results" |
 * | (none)    | stopped, idle                           | not counted          | "Calculation stopped" |
 *
 * `stopped` is a run the person ended themselves: it has its own line and glyph, is quiet (no
 * lane, no count, no notification) and clears once the conversation is looked at.
 *
 * Read from here: the top bar's capsules, the sidebar's strip and group counts and the Activity
 * link's badge (the `running` count), the switcher's `is:` filters, the board's sections, the tab
 * title and icon dot, and which events notify (`needs_you`, `answer_failed` and `job_failed` are
 * `needs`; `answer` and `job_completed` are `new`). The board adds one measure of its own, "finished
 * today": results from today that were already looked at, so it is never the same words as "new".
 *
 * Two counts are not lanes and never say "new" for something else: the bell counts unread notices
 * (what the app told the person, in its own list), and the tab title reads `(N need you · M new)`
 * from the `needs` and `new` lanes, with the real numbers.
 */
export type Lane = 'needs' | 'running' | 'new';

export function laneOf(state: ConversationState): Lane | null {
  switch (state) {
    case 'needs_you':
    case 'failed':
    case 'interrupted':
      return 'needs';
    case 'answering':
    case 'in_line':
    case 'calculating':
      return 'running';
    case 'unread':
      return 'new';
    default:
      return null;
  }
}

/** Whether the conversation belongs in the `needs` lane. */
export const needsYou = (state: ConversationState): boolean => laneOf(state) === 'needs';

/** Whether something in the conversation is for the person: it needs them, or holds a new result. */
export function needsAttention(state: ConversationState): boolean {
  const lane = laneOf(state);
  return lane === 'needs' || lane === 'new';
}

/* ── store access ──────────────────────────────────────────────────────────── */

/**
 * The context for one conversation from the store. `viewing` is passed in because the store does
 * not know whether the tab is visible.
 */
export function statusContext(s: ChatState, id: string, viewing: boolean): StatusContext {
  return {
    turn: s.turns[id],
    held: s.heldSends[id],
    runningTurns: runningTurnCount(s),
    jobFeed: s.jobFeed,
    // On screen means the route shows it: on a panel route `activeId` is only the last one opened.
    viewing: viewing && s.screenId === id,
    viewer: s.viewer,
    // Runs the activity snapshot reports for this conversation's session. A selector that reads
    // this must also subscribe to `useKnownJobs` (see `useConversationStatus`).
    knownJobs: knownJobsOf(useKnownJobs.getState().jobs, s.conversations[id]?.sessionId ?? null),
    remote: remoteStateOf(useKnownJobs.getState(), s.conversations[id]?.sessionId ?? null),
  };
}

interface Memo {
  conv: Conversation;
  turn: LiveTurn | undefined;
  held: HeldSend | undefined;
  /** The turns map, remembered only while a message is held (its words count them). */
  turns: unknown;
  feed: readonly JobFeedItem[];
  viewer: string | null;
  jobs: unknown;
  sessions: unknown;
  requests: unknown;
  status: ConversationStatus;
}

const memos = new Map<string, Memo>();

/** How many statuses `statusOf` has worked out rather than remembered, for tests of that. */
let computations = 0;
export const statusComputations = (): number => computations;
const MAX_MEMOS = 1_000;

/**
 * `conversationStatus` for a conversation of the store, remembered while nothing it reads has
 * changed. A token changes one conversation's messages and nothing else, so every surface that
 * walks all conversations (the strip, the sidebar, the title, the switcher) recomputes one status
 * per token instead of all of them. Keyed on the identity of each input: the conversation (its
 * messages), its turn and held message, the feed, the viewer, and the known-run maps.
 */
export function statusOf(s: ChatState, id: string, viewing: boolean): ConversationStatus | null {
  const conv = Object.hasOwn(s.conversations, id) ? s.conversations[id] : undefined;
  if (!conv) return null;
  const known = useKnownJobs.getState();
  const screen = viewing && s.screenId === id;
  const key = screen ? `${id}\u0000v` : id;
  const turn = s.turns[id];
  const held = s.heldSends[id];
  const hit = memos.get(key);
  if (
    hit &&
    hit.conv === conv &&
    hit.turn === turn &&
    hit.held === held &&
    hit.turns === (held ? s.turns : null) &&
    hit.feed === s.jobFeed &&
    hit.viewer === s.viewer &&
    hit.jobs === known.jobs &&
    hit.sessions === known.sessions &&
    hit.requests === known.awaitingRequests
  ) {
    return hit.status;
  }
  computations += 1;
  const status = conversationStatus(conv, statusContext(s, id, viewing));
  if (memos.size >= MAX_MEMOS) memos.clear();
  memos.set(key, {
    conv,
    turn,
    held,
    turns: held ? s.turns : null,
    feed: s.jobFeed,
    viewer: s.viewer,
    jobs: known.jobs,
    sessions: known.sessions,
    requests: known.awaitingRequests,
    status,
  });
  return status;
}

/**
 * The conversation's status as one string, for a zustand selector: it changes when the state, the
 * line, the count or the start does, and not when a token arrives, so a row subscribed to it does
 * not render per token. Decode with `parseStatusKey`. Empty for an unknown conversation.
 */
export function statusKey(s: ChatState, id: string, viewing: boolean): string {
  const status = statusOf(s, id, viewing);
  if (!status) return '';
  return JSON.stringify([status.state, status.runningJobs, status.line, status.since]);
}

export const IDLE: ConversationStatus = { state: 'idle', runningJobs: 0, line: '', since: null };

export function parseStatusKey(key: string): ConversationStatus {
  if (!key) return IDLE;
  try {
    const [state, runningJobs, line, since] = JSON.parse(key) as [
      ConversationState,
      number,
      string,
      number | null,
    ];
    return { state, runningJobs, line, since };
  } catch {
    return IDLE;
  }
}

/**
 * The conversations in each lane, as three counts joined by `.` — a primitive a zustand selector
 * can compare, so a top bar subscribed to it renders on a lane change and not per token. Counts
 * by winning state, so a conversation is in one lane only.
 */
export function laneCountsKey(s: ChatState, viewing: boolean): string {
  const counts = { needs: 0, running: 0, new: 0 };
  for (const id of s.order) {
    const status = statusOf(s, id, viewing);
    const lane = status ? laneOf(status.state) : null;
    if (lane) counts[lane] += 1;
  }
  return `${counts.needs}.${counts.running}.${counts.new}`;
}

/** The conversation ids in a lane, most urgent first (needs), then most recent activity. */
export function idsInLane(s: ChatState, lane: Lane, viewing: boolean): string[] {
  const found: { id: string; at: number }[] = [];
  for (const id of s.order) {
    const conv = s.conversations[id];
    const status = statusOf(s, id, viewing);
    if (conv && status && laneOf(status.state) === lane)
      found.push({ id, at: conv.lastActivityAt ?? conv.updatedAt });
  }
  return found.sort((a, b) => b.at - a.at).map((x) => x.id);
}

/**
 * How many conversations hold news — an answer, a failure, a question — that the person has not
 * seen, as a number for the tab title. Feed items that belong to no conversation count one each.
 */
export function attentionCount(s: ChatState, viewing: boolean): number {
  return attentionSummary(s, viewing).count;
}

/** What the tab icon's dot says: a failure (red), something waiting on the person (amber), news (blue). */
export type IconBadge = 'failed' | 'needs' | 'new';

/** The count for the title and the kind of dot for the icon, from one pass over the conversations. */
export function attentionSummary(
  s: ChatState,
  viewing: boolean,
): { count: number; needs: number; fresh: number; badge: IconBadge | null } {
  let needs = 0;
  let fresh = 0;
  let failed = false;
  let asked = false;
  for (const id of s.order) {
    const state = statusOf(s, id, viewing)?.state;
    if (!state || !needsAttention(state)) continue;
    if (laneOf(state) === 'needs') needs += 1;
    else fresh += 1;
    if (state === 'failed') failed = true;
    else if (state === 'needs_you' || state === 'interrupted') asked = true;
  }
  for (const item of s.jobFeed) {
    if (item.conversationId === null && !item.seen && !item.dismissed) fresh += 1;
  }
  const count = needs + fresh;
  return {
    count,
    needs,
    fresh,
    badge: count === 0 ? null : failed ? 'failed' : asked ? 'needs' : 'new',
  };
}

/**
 * `attentionSummary` as a string a selector can compare: `needs.new.badge`, e.g. `2.5.failed`, or
 * `0.0.` for nothing. The tab title reads both counts from it.
 */
export function attentionKey(s: ChatState, viewing: boolean): string {
  const { needs, fresh, badge } = attentionSummary(s, viewing);
  return `${needs}.${fresh}.${badge ?? ''}`;
}
