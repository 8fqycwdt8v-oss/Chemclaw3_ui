/**
 * What an `exhibit` frame does when it arrives.
 *
 * - **Turn stream** (`exhibitArrived`): the agent wrote or revised an artefact for this reader.
 *   Refetch the list; a created artefact opens the pane (per `useExhibitPane.autoOpen`) only for
 *   the conversation on screen.
 * - **Push-back stream** (`exhibitPushed`): someone else's act (colleague or another tab). Refetch
 *   only; nothing opens. `exhibit_draft` frames arrive on the turn stream first (`draftArrived`,
 *   held in `exhibitDrafts.ts`). Both paths refetch what a write can change (`refreshExhibitReads`):
 *   the list, heads and histories — never a numbered revision or a diff, which are immutable.
 *
 * An agent's new artefact or draft never takes the pane away from an artefact with an unsaved edit
 * (`exhibitEdits.ts`): the new one waits in the picker and on its card instead.
 */

import { keys, queryClient } from '../api/queryClient.ts';
import type { ExhibitDraftEvent, ExhibitEvent, ToolFailedEvent } from '../../shared/events.ts';
import type { ExhibitHeader, ExhibitListOut } from '../../shared/exhibits.ts';
import { useExhibitPane } from './exhibitPane.ts';
import { useChatStore } from './chatStore.ts';
import { dropEdit, hasUnsavedEdit, useExhibitEdits } from './exhibitEdits.ts';
import {
  applyDraft,
  discardUnsettled,
  dropDraft,
  failDraft,
  settleDraft,
} from './exhibitDrafts.ts';

/**
 * Refetch what a write can change: the session's list, and the head and revision log of `exhibitId`
 * (of every artefact when it is not known). Numbered revisions and diffs are immutable and kept.
 * `keepHead` leaves a head the caller just seeded from the write's own answer. Resolves once
 * settled, answered or failed.
 */
export function refreshExhibitReads(
  sessionId: string,
  exhibitId?: string,
  { keepHead = false }: { keepHead?: boolean } = {},
): Promise<void> {
  // The cross-session page lists this one too; it is cheap to mark and only refetches if open.
  void queryClient.invalidateQueries({ queryKey: keys.myExhibits });
  const [root] = keys.exhibits(sessionId);
  return queryClient.invalidateQueries({
    predicate: ({ queryKey: key }) => {
      if (key[0] !== root || key[1] !== sessionId) return false;
      if (key.length === 2) return true;
      if (exhibitId !== undefined && key[2] !== exhibitId) return false;
      return key[3] === 'revisions' || (key[3] === 0 && !keepHead);
    },
  });
}

const refetch = (sessionId: string, exhibitId?: string): Promise<void> =>
  refreshExhibitReads(sessionId, exhibitId);

/** Whether the artefact in front of this session holds an edit an agent act must not swap out. */
function editingInFront(sessionId: string): boolean {
  const focus = useExhibitPane.getState().focus[sessionId];
  return (
    focus !== undefined && hasUnsavedEdit(useExhibitEdits.getState(), sessionId, focus.exhibitId)
  );
}

/**
 * The conversation on screen when `sessionId` is its session (`screenId` is set only by a conversation route), else
 * `null`.
 */
function onScreen(sessionId: string): string | null {
  const { screenId, conversations } = useChatStore.getState();
  return screenId !== null && conversations[screenId]?.sessionId === sessionId ? screenId : null;
}

export function exhibitArrived(sessionId: string, event: ExhibitEvent): void {
  if (event.op === 'deleted') {
    // Not something a turn does; a service that said so is read as the delete it names.
    exhibitDeleted(sessionId, event.exhibit_id);
    return;
  }
  const refreshed = refetch(sessionId, event.exhibit_id || undefined);
  // Keep the replaced draft on screen until the list can show the artefact, so the swap never
  // blanks.
  const settled = event.exhibit_id ? settleDraft(sessionId, event) : null;
  if (settled !== null) void refreshed.finally(() => dropDraft(sessionId, settled));
  if (event.op !== 'created' || !event.exhibit_id) return;
  if (editingInFront(sessionId)) return;
  // Only where the reader is looking. A turn keeps running after its reader switches conversation,
  // and opening the column then would put the *other* conversation's artefact rule into this one's
  // screen — the pane shows this session's list, so it would open on something unrelated to the
  // artefact that caused it. Off screen, the new artefact is put in front for when they come back.
  const screen = onScreen(sessionId);
  if (screen) useExhibitPane.getState().autoOpen(sessionId, event.exhibit_id, screen);
  else useExhibitPane.getState().focusOnly(sessionId, event.exhibit_id);
}

export function exhibitPushed(sessionId: string, deleted?: string): void {
  if (deleted) exhibitDeleted(sessionId, deleted);
  else void refetch(sessionId);
}

/**
 * An artefact was removed, here or in another tab: forget what is held for it — the focus, the
 * chips naming it, an unsaved edit of it and every cached read — then refetch the lists. The pane
 * falls back to the first artefact left.
 */
export function exhibitDeleted(sessionId: string, exhibitId: string): void {
  useExhibitPane.getState().forgetExhibit(sessionId, exhibitId);
  dropEdit(sessionId, exhibitId);
  const [root] = keys.exhibits(sessionId);
  queryClient.removeQueries({
    predicate: ({ queryKey: key }) =>
      key[0] === root && key[1] === sessionId && key[2] === exhibitId,
  });
  // Out of the cached lists at once, so the pane's fallback never lands on it while the refetch
  // is on its way.
  queryClient.setQueryData<ExhibitListOut>(keys.exhibits(sessionId), (list) =>
    list ? { ...list, exhibits: list.exhibits.filter((x) => x.exhibit_id !== exhibitId) } : list,
  );
  queryClient.setQueriesData<ExhibitHeader[]>({ queryKey: keys.myExhibits }, (rows) =>
    Array.isArray(rows) ? rows.filter((x) => x.exhibit_id !== exhibitId) : rows,
  );
  void refetch(sessionId);
}

/**
 * An `exhibit_draft` frame: a document still being written. A create's first frame opens the pane
 * under the same rule as `exhibitArrived`; a revise opens nothing.
 */
export function draftArrived(sessionId: string, event: ExhibitDraftEvent): void {
  const began = applyDraft(sessionId, event);
  const screen = onScreen(sessionId);
  if (began && screen && !editingInFront(sessionId)) useExhibitPane.getState().openForDraft(screen);
}

/** The two tools whose calls stream drafts, and the draft op each one's call is. */
const DRAFTING_TOOLS: Readonly<Record<string, 'create' | 'revise'>> = {
  create_exhibit: 'create',
  revise_exhibit: 'revise',
};

/** A tool call raised on the turn stream: if it was one that drafts, its draft is discarded now. */
export function draftToolFailed(sessionId: string, event: ToolFailedEvent): void {
  const op = DRAFTING_TOOLS[event.tool];
  if (op) failDraft(sessionId, op, event.call_id ?? '');
}

/** The turn is over: a draft that never became an artefact is discarded. */
export function draftsEnded(sessionId: string): void {
  discardUnsettled(sessionId);
}
