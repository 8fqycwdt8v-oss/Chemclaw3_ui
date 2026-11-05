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

import type { JobTerminalEvent } from '../../shared/events.ts';
import { openPath } from '../lib/navigateRef.ts';
import { announceStatus } from './announce.ts';
import { useChatStore, type JobFeedItem } from './chatStore.ts';
import { useProjects } from './projects.ts';
import { useToasts, type ToastTone } from './toasts.ts';
import type { AssistantMessage, Conversation } from './types.ts';

export type NotifyKind = 'answer' | 'needs_you' | 'answer_failed' | 'job_completed' | 'job_failed';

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
}

const TITLE: Record<NotifyKind, string> = {
  answer: 'Answer ready',
  needs_you: 'Waiting for you',
  answer_failed: 'Answer failed',
  job_completed: 'Calculation finished',
  job_failed: 'Calculation failed',
};

const TONE: Record<NotifyKind, ToastTone> = {
  answer: 'ok',
  needs_you: 'warn',
  answer_failed: 'danger',
  job_completed: 'ok',
  job_failed: 'danger',
};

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

const newestAssistant = (conv: Conversation): AssistantMessage | undefined => {
  for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
    const m = conv.messages[i];
    if (m?.role === 'assistant') return m;
  }
  return undefined;
};

/**
 * What a turn that has just ended means to someone elsewhere. Nothing for one the person stopped,
 * or one a reload cut off (recovered later).
 */
export function eventForTurn(conv: Conversation): NotifyEvent | null {
  const message = newestAssistant(conv);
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
  const asking = message.trace.find((e) => e.kind === 'approval_request' || e.kind === 'question');
  if (asking) {
    return {
      ...base,
      kind: 'needs_you',
      title: TITLE.needs_you,
      detail:
        asking.kind === 'approval_request' ? 'A plan needs your decision' : 'A question for you',
    };
  }
  return {
    ...base,
    kind: 'answer',
    title: TITLE.answer,
    detail: firstLine(message.finalText || message.streamedText),
  };
}

export function eventForJob(item: JobFeedItem): NotifyEvent {
  const failed = item.event.type === 'job_failed';
  const kind = failed ? 'job_failed' : 'job_completed';
  const detail = failed
    ? firstLine(
        (item.event as Extract<JobTerminalEvent, { type: 'job_failed' }>).reason ||
          'The run failed',
      )
    : summaryLine((item.event as Extract<JobTerminalEvent, { type: 'job_completed' }>).summary);
  return {
    kind,
    conversationId: item.conversationId,
    tag: item.event.job_id,
    title: TITLE[kind],
    detail,
    local: false,
  };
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

/** Show the event where the person can see it, or nowhere if they already are looking at it. */
export function deliver(event: NotifyEvent): void {
  const { activeId } = useChatStore.getState();
  const visible = !document.hidden;
  if (visible && event.conversationId !== null && activeId === event.conversationId) return;
  const body = bodyOf(event);

  if (visible) {
    if (!event.conversationId) return;
    useToasts.getState().push({
      id: event.tag,
      tone: TONE[event.kind],
      title: event.title,
      body,
      conversationId: event.conversationId,
    });
    // A turn's end is already said by the live region (`announceAnswerReady`); a run's is not.
    if (!event.local) announceStatus(`${event.title}. ${body}`);
    return;
  }

  // Out of sight. A run's ending reaches every tab, so only the leader speaks for it.
  if (!osNotificationsAllowed() || (!event.local && !leaderCheck())) return;
  try {
    const notification = new Notification(event.title, { body, tag: event.tag });
    notification.onclick = () => {
      window.focus();
      if (event.conversationId) openPath(`/c/${event.conversationId}`);
      notification.close();
    };
  } catch {
    // Some engines refuse to construct one outside a service worker; the title count remains.
  }
}
