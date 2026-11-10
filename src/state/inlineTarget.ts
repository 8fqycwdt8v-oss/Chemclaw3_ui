/**
 * What a row in a "needs you" list can be decided or answered with, without opening its
 * conversation: a plan waiting for a decision (read from `GET /sessions/{id}/plan` when the card
 * opens) or a held-open question the service named for the session (`GET /pending`). A question
 * the agent asked inside its answer is answered by sending a message, which belongs in the
 * conversation, so it has no target here. One answer for the sidebar, the strip and the board.
 */

import type { ChatState } from './chatStore.ts';
import { decisionOf } from './planDecisions.ts';
import { useKnownJobs } from './knownJobs.ts';
import type { AssistantMessage } from './types.ts';

export type InlineTarget =
  | { kind: 'plan'; conversationId: string; sessionId: string; planHash: string | null }
  | { kind: 'question'; conversationId: string; sessionId: string };

const newestAssistant = (messages: readonly { role: string }[]): AssistantMessage | undefined => {
  const last = messages.at(-1);
  return last?.role === 'assistant' ? (last as AssistantMessage) : undefined;
};

export function inlineTargetOf(s: ChatState, conversationId: string): InlineTarget | null {
  const conv = Object.hasOwn(s.conversations, conversationId)
    ? s.conversations[conversationId]
    : undefined;
  const sessionId = conv?.sessionId;
  if (!conv || !sessionId || s.turns[conversationId]) return null;
  const last = newestAssistant(conv.messages);
  if (last && last.status !== 'streaming') {
    if (last.trace.some((e) => e.kind === 'question')) return null;
    if (
      last.trace.some((e) => e.kind === 'approval_request') &&
      decisionOf(last.latestPlanHash) === undefined
    ) {
      return { kind: 'plan', conversationId, sessionId, planHash: last.latestPlanHash };
    }
  }
  const known = useKnownJobs.getState();
  const snap = Object.hasOwn(known.sessions, sessionId) ? known.sessions[sessionId] : undefined;
  const held =
    (snap?.awaiting ?? 0) > 0 ||
    Object.values(known.awaitingRequests).some((r) => r.sessionId === sessionId);
  return held ? { kind: 'question', conversationId, sessionId } : null;
}
