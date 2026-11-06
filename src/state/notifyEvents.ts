/**
 * Telling the person that work finished somewhere they are not looking.
 *
 * Two sources, because each is known to only one place. A turn ending (an answer, a question, a
 * failure) is seen only by the tab that ran it: it was never persisted, so no other tab can know.
 * A finished run arrives in every tab (the leader relays it), so only the leader tab shows an OS
 * notification for it and the rest stay quiet. Where it is shown follows what the person can see:
 * nothing for the conversation on screen, an in-app toast when the tab is in front, an OS
 * notification (opt-in, permission granted) when it is not.
 */

import { openPath } from '../lib/navigateRef.ts';
import { announceStatus } from './announce.ts';
import { resetWithHistory, useChatStore, type JobFeedItem } from './chatStore.ts';
import { endingOf } from './conversationStatus.ts';
import { usePrefsStore } from './prefsStore.ts';
import { useProjects } from './projects.ts';
import { planDecisionLock } from './planDecision.ts';
import { useToasts, type ToastTone } from './toasts.ts';
import { viewedAt } from './turns.ts';
import type { AssistantMessage, Conversation } from './types.ts';

export type NotifyKind =
  'answer' | 'needs_you' | 'answer_failed' | 'job_completed' | 'job_failed' | 'job_ended';

export interface NotifyEvent {
  kind: NotifyKind;
  conversationId: string | null;
  /** Per event, so a repeat replaces the earlier one instead of stacking. */
  tag: string;
  /** The notification's title: what happened. */
  title: string;
  /** What it was about, in a line. */
  detail: string;
  /** Known to this tab alone (a turn ending) rather than relayed to every tab (a run ending). */
  local: boolean;
  /** The reply ended but a calculation it launched is still open: "ready" would overstate it. */
  running?: boolean;
}

const TITLE: Record<NotifyKind, string> = {
  answer: 'Answer ready',
  needs_you: 'Waiting for you',
  answer_failed: 'Answer failed',
  job_completed: 'Calculation finished',
  job_failed: 'Calculation failed',
  job_ended: 'Calculation ended',
};

const TONE: Record<NotifyKind, ToastTone> = {
  answer: 'ok',
  needs_you: 'warn',
  answer_failed: 'danger',
  job_completed: 'ok',
  job_failed: 'danger',
  job_ended: 'warn',
};

/** The width from which the sidebar is a column rather than a drawer (Tailwind's `lg`). */
export const SIDEBAR_COLUMN_QUERY = '(min-width: 1024px)';

/** The first line worth showing of some text, cut at `max` characters. */
export function firstLine(text: string, max = 120): string {
  const line = text.split('\n').find((l) => l.trim()) ?? '';
  const flat = line.replace(/[#>*_`]+/g, '').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A run's result in a few words, probed because the summary is an untyped dictionary upstream. */
export function summaryLine(summary: Record<string, unknown> | undefined): string {
  const fields = summary ?? {};
  for (const key of ['headline', 'message', 'text'] as const) {
    const v = fields[key];
    if (typeof v === 'string' && v.trim()) return firstLine(v);
  }
  const energy = fields.total_energy_hartree;
  if (typeof energy === 'number') {
    const note = fields.converged === false ? ', not converged' : '';
    return `Energy ${energy.toFixed(5)} Eh${note}`;
  }
  if (fields.converged === false) return 'Did not converge';
  return '';
}

/**
 * What came out of the news in a conversation, as plain text for a row's second line: the headline
 * of the run that finished after the person last looked (when it is newer than the answer), else
 * the first line of the answer. Empty when there is nothing to say.
 */
export function resultHeadline(conv: Conversation, feed: readonly JobFeedItem[]): string {
  const viewed = viewedAt(conv);
  const last = conv.messages.findLast?.((m): m is AssistantMessage => m.role === 'assistant');
  const answerAt = last?.status === 'done' ? (last.endedAt ?? 0) : 0;
  for (const item of feed) {
    if (item.conversationId !== conv.id || item.dismissed || item.seen) continue;
    if (item.event.type !== 'job_completed' || item.receivedAt <= viewed) continue;
    if (item.receivedAt < answerAt) continue;
    const line = summaryLine(item.event.summary);
    if (line) return line;
  }
  return last?.status === 'done' ? firstLine(last.finalText ?? '') : '';
}

/**
 * What a turn that has just ended means to someone elsewhere. `messageId` is the answer that turn
 * was writing: if it is gone (a message held for a free slot is taken back out of the transcript)
 * nothing ended and there is nothing to say. Nothing either for a turn the person stopped or one a
 * reload cut off (recovered later).
 */
export function eventForTurn(conv: Conversation, messageId: string): NotifyEvent | null {
  const message = conv.messages.find(
    (m): m is AssistantMessage => m.role === 'assistant' && m.id === messageId,
  );
  if (!message) return null;
  const base = { conversationId: conv.id, local: true, tag: `answer:${message.id}` };
  if (message.status === 'error' && message.error?.kind !== 'turn_interrupted') {
    return {
      ...base,
      kind: 'answer_failed',
      title: TITLE.answer_failed,
      detail: firstLine(message.error?.message ?? 'The answer failed'),
    };
  }
  if (message.status !== 'done') return null;
  const question = message.trace.some((e) => e.kind === 'question');
  // A plan only someone else may decide (a turn followed in a shared conversation) is not waiting
  // on this person.
  const decision =
    message.trace.some((e) => e.kind === 'approval_request') &&
    planDecisionLock(message.latestPlanAuthor, useChatStore.getState().viewer, conv.membership) ===
      null;
  if (question || decision) {
    return {
      ...base,
      kind: 'needs_you',
      title: TITLE.needs_you,
      detail: question ? 'A question for you' : 'A plan needs your decision',
    };
  }
  // A reply that launched a calculation which has not reported is not the finished result.
  const running = message.trace.some(
    (e) => e.kind === 'job_started' && e.job?.jobId && !e.job.settled && e.job.kind !== 'awaiting',
  );
  return {
    ...base,
    kind: 'answer',
    title: running ? 'Started a calculation' : TITLE.answer,
    ...(running ? { running: true } : {}),
    detail: firstLine(message.finalText || message.streamedText),
  };
}

/** A failed run's reason in a toast: the cause in a few words, the rest is on the run. */
const FAILURE_DETAIL_MAX = 90;

/**
 * A run's ending as an event, or `null` for one that says nothing: the person's own stop. The feed
 * item may have crossed tabs, so what is read from it is checked, not assumed: a malformed note
 * says nothing rather than throwing.
 */
export function eventForJob(item: JobFeedItem): NotifyEvent | null {
  const ending = endingOf(item);
  if (ending === 'cancelled') return null;
  const kind: NotifyKind =
    ending === 'failed' ? 'job_failed' : ending === 'unknown' ? 'job_ended' : 'job_completed';
  const reason = (item.event as { reason?: unknown }).reason;
  const summary = (item.event as { summary?: unknown }).summary;
  const detail =
    ending === 'failed'
      ? firstLine(
          typeof reason === 'string' && reason ? reason : 'The run failed',
          FAILURE_DETAIL_MAX,
        )
      : ending === 'unknown'
        ? 'No result recorded'
        : summaryLine(
            typeof summary === 'object' && summary !== null
              ? (summary as Record<string, unknown>)
              : undefined,
          );
  const jobId = (item.event as { job_id?: unknown }).job_id;
  return {
    kind,
    conversationId: typeof item.conversationId === 'string' ? item.conversationId : null,
    // One tag per launch of a run in its conversation: a job id alone repeats across
    // conversations, and an ending read back without a `seq` is told by when it arrived.
    tag:
      typeof jobId === 'string'
        ? `${jobId}:${typeof item.sessionId === 'string' ? item.sessionId : ''}:${item.seq ?? item.receivedAt}`
        : '',
    title: TITLE[kind],
    detail,
    local: false,
  };
}

/**
 * What a desktop notification says unless the person asked for details: where and what kind of
 * thing, never the content. A notification shows on a locked screen and in screen shares.
 */
export function genericBodyOf(event: NotifyEvent): string {
  const conv = event.conversationId
    ? useChatStore.getState().conversations[event.conversationId]
    : undefined;
  // A title defaults to the first words of the person's own question, so it is content. One they
  // chose themselves (renamed) is theirs to have put on a lock screen.
  const where = conv?.customTitle && conv.title ? ` in ${conv.title}` : '';
  switch (event.kind) {
    case 'answer':
      return event.running ? `Reply ready, calculation running${where}` : `Answer ready${where}`;
    case 'needs_you':
      return 'Needs your input';
    case 'answer_failed':
      return `Answer failed${where}`;
    case 'job_completed':
      return 'Calculation finished';
    case 'job_failed':
      return 'Calculation failed';
    case 'job_ended':
      return 'Calculation ended';
  }
}

/** `Project · Title: detail`, as far as each part is known. */
export function bodyOf(event: NotifyEvent): string {
  const conv = event.conversationId
    ? useChatStore.getState().conversations[event.conversationId]
    : undefined;
  const projectId = conv?.projectId;
  const project = projectId
    ? useProjects.getState().projects.find((p) => p.id === projectId && !p.archived)?.name
    : undefined;
  const where = [project, conv?.title].filter(Boolean).join(' · ');
  return [where, event.detail].filter(Boolean).join(': ') || event.title;
}

/** Whether this tab holds the account's job streams; true where there is no election. */
let leaderCheck: () => boolean = () => true;
export function setLeaderCheck(fn: () => boolean): void {
  leaderCheck = fn;
}

export function osNotificationsAllowed(): boolean {
  return (
    useChatStore.getState().notifyOnJobComplete &&
    typeof Notification !== 'undefined' &&
    Notification.permission === 'granted'
  );
}

/**
 * Whether another surface on screen already says it, so a toast would be the same event twice: what
 * needs the person is a row in the sidebar's strip while the sidebar is a column (not a closed
 * drawer). News has no row of its own, so it always gets its notice.
 */
function shownElsewhere(event: NotifyEvent): boolean {
  const needsYou =
    event.kind !== 'answer' && event.kind !== 'job_completed' && event.kind !== 'job_ended';
  return (
    needsYou &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(SIDEBAR_COLUMN_QUERY).matches
  );
}

/** Notifications posted and not yet closed, so a sign-out can take them down. Bounded. */
const posted = new Map<string, Notification>();
const MAX_POSTED = 20;

/** Close every notification this tab posted: their text belongs to the account that is leaving. */
export function closeAllNotifications(): void {
  for (const notification of posted.values()) {
    try {
      notification.close();
    } catch {
      // Already gone.
    }
  }
  posted.clear();
}
resetWithHistory(closeAllNotifications);

/** Show the event where the person can see it, or nowhere if they already are looking at it. */
export function deliver(event: NotifyEvent): void {
  if (typeof event.tag !== 'string' || typeof event.title !== 'string') return;
  // What is in front is the route's conversation: on a panel (`/activity`, `/jobs`) none is, and
  // the last one opened (`activeId`) is not being looked at.
  const { screenId } = useChatStore.getState();
  const visible = !document.hidden;
  if (visible && event.conversationId !== null && screenId === event.conversationId) return;
  const body = bodyOf(event);

  if (visible) {
    if (!event.conversationId) return;
    useToasts.getState().push(
      {
        id: event.tag,
        tone: TONE[event.kind],
        kind: event.kind,
        title: event.title,
        body,
        conversationId: event.conversationId,
      },
      { quiet: shownElsewhere(event) },
    );
    // A turn's end is already said by the live region (`announceAnswerReady`); a run's is not.
    if (!event.local) announceStatus(`${event.title}. ${body}`);
    return;
  }

  // Out of sight. A run's ending reaches every tab, so only the leader speaks for it.
  if (!osNotificationsAllowed() || (!event.local && !leaderCheck())) return;
  try {
    const details = usePrefsStore.getState().notifyDetails;
    const notification = new Notification(details ? event.title : 'Chemclaw', {
      body: details ? body : genericBodyOf(event),
      tag: event.tag,
    });
    posted.delete(event.tag);
    posted.set(event.tag, notification);
    if (posted.size > MAX_POSTED) {
      const oldest = posted.keys().next().value;
      if (oldest !== undefined) posted.delete(oldest);
    }
    notification.onclick = () => {
      window.focus();
      if (event.conversationId) openPath(`/c/${event.conversationId}`);
      notification.close();
      posted.delete(event.tag);
    };
  } catch {
    // Some engines refuse to construct one outside a service worker; the title count remains.
  }
}
