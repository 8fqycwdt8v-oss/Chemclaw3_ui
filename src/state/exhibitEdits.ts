/**
 * A chemist's unsaved document edits, per session and artefact, held outside the views that draw
 * them.
 *
 * The pane remounts its body for many ordinary reasons: the Index tab, another artefact or revision
 * picked, Close and reopen, the narrow-screen sheet, a new conversation on screen, an agent draft
 * arriving. An edit held in component state died with every one of them. Here it survives until it
 * is saved, cancelled or discarded, and the page asks before it is left with one (`beforeunload`).
 * Not persisted: a reload still loses it, after the browser's own warning.
 */

import { create } from 'zustand';

export interface DocumentEdit {
  /** The text as the chemist has it now. */
  text: string;
  /** The revision the edit was started on: what the save names as its parent. */
  base: number;
  /** The text of `base`, to tell a real change from an opened editor. */
  from: string;
  /** "What you changed", for the revision history. */
  note: string;
}

interface EditsState {
  documents: Record<string, DocumentEdit>;
}

export const useExhibitEdits = create<EditsState>()(() => ({ documents: {} }));

const keyOf = (sessionId: string, exhibitId: string): string => `${sessionId}\u0000${exhibitId}`;

export const documentEditOf = (
  s: EditsState,
  sessionId: string,
  exhibitId: string,
): DocumentEdit | null => s.documents[keyOf(sessionId, exhibitId)] ?? null;

/** Whether an open editor holds something that would be lost: changed text or a typed note. */
export const isUnsaved = (edit: DocumentEdit | null): boolean =>
  edit !== null && (edit.text !== edit.from || edit.note.trim() !== '');

/** Whether this artefact has an unsaved edit — the pane's reason not to swap it out. */
export const hasUnsavedEdit = (s: EditsState, sessionId: string, exhibitId: string): boolean =>
  isUnsaved(documentEditOf(s, sessionId, exhibitId));

/** Open, change or (with `null`) close one artefact's editor. */
export function setDocumentEdit(
  sessionId: string,
  exhibitId: string,
  edit: DocumentEdit | null,
): void {
  useExhibitEdits.setState((s) => {
    const documents = { ...s.documents };
    if (edit) documents[keyOf(sessionId, exhibitId)] = edit;
    else delete documents[keyOf(sessionId, exhibitId)];
    return { documents };
  });
}

/** The artefact was deleted: an edit of it has nothing left to be saved onto. */
export function dropEdit(sessionId: string, exhibitId: string): void {
  setDocumentEdit(sessionId, exhibitId, null);
}

/** The conversation was deleted: its edits go with it. */
export function dropEditsForSession(sessionId: string): void {
  const prefix = `${sessionId}\u0000`;
  useExhibitEdits.setState((s) => ({
    documents: Object.fromEntries(
      Object.entries(s.documents).filter(([key]) => !key.startsWith(prefix)),
    ),
  }));
}

export function dropAllEdits(): void {
  useExhibitEdits.setState({ documents: {} });
}

export const anyUnsavedEdit = (): boolean =>
  Object.values(useExhibitEdits.getState().documents).some(isUnsaved);

// Installed once, by the first module that holds an edit. The browser shows its own wording; the
// handler only says whether to ask.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (event) => {
    if (!anyUnsavedEdit()) return;
    event.preventDefault();
    // Older engines read the return value rather than `preventDefault`.
    event.returnValue = '';
  });
}
