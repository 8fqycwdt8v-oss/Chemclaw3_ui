/**
 * Saving a chemist's revision, and handling a 409 when the artefact moved underneath it (agent or
 * colleague revisions are ordinary). Shared by every editable view.
 *
 * - **`stale`** holds the edit, its base and the head the service named (`StaleRevisionError`);
 *   `RebasePrompt` diffs head against base so the chemist sees what changed.
 * - **`retryOnHead`** is never automatic: a silent rebase is the overwrite the 409 prevents. An
 *   edit that can say what it changed (`replay`: one cell, one detach, a title) is re-applied to the
 *   head's stored spec, so the other person's changes stay. An edit that cannot (a whole document)
 *   replaces the head, and the prompt says "replace", not "on top of".
 * - A save that lands seeds the head's cache with the revision the service returned, so the pane
 *   never draws the old head after the editor closes, then refetches what that write can change.
 */

import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext.tsx';
import { api } from '../../api/client.ts';
import { StaleRevisionError } from '../../api/errors.ts';
import { keys, queryClient } from '../../api/queryClient.ts';
import { useExhibitPane } from '../../state/exhibitPane.ts';
import { refreshExhibitReads } from '../../state/exhibitEvents.ts';
import { isSpec, type ExhibitView, type RawExhibitSpec } from '../../../shared/exhibits.ts';

/** Re-apply one edit to the head as it is now; `null` when it no longer fits (row gone, re-bound). */
export type Replay = (head: ExhibitView) => RawExhibitSpec | null;

export interface SaveOptions {
  /** How to apply this edit to a newer head. Absent: the edit is a whole replacement. */
  replay?: Replay;
  /** A new title, sent with the revision. */
  title?: string;
}

export type ReviseState =
  | { status: 'idle' }
  | { status: 'saving' }
  | {
      status: 'stale';
      /** The revision the edit was written against. */
      base: number;
      /** The head the service named, or `null` when it named none (then the head is re-read). */
      head: number | null;
      spec: RawExhibitSpec;
      changeNote: string;
      options: SaveOptions;
      /** Why the last retry did not land, with the edit still held. */
      problem: string | null;
      retrying: boolean;
    }
  | { status: 'failed'; message: string };

export interface Revise {
  state: ReviseState;
  /**
   * Save `spec` as a revision on top of `base`; resolves `true` on success.
   *
   * `base` is the revision the edit started on, never the one on screen at save time: the head can
   * refetch while typing, and posting against an unseen revision would drop its changes without a
   * 409. `spec` is a stored spec built from `raw_spec`, so untouched bindings go back verbatim.
   */
  save: (
    spec: RawExhibitSpec,
    changeNote: string,
    base: number,
    options?: SaveOptions,
  ) => Promise<boolean>;
  /** Apply the stale edit to the head (replayed when it can be, else as a replacement). */
  retryOnHead: () => Promise<boolean>;
  /** Drop the stale edit and show the head. */
  discard: () => void;
  reset: () => void;
}

const IDLE: ReviseState = { status: 'idle' };

const messageOf = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback;

export function useRevise(sessionId: string, view: ExhibitView): Revise {
  const { auth } = useAuth();
  // Owned by one artefact: a state left from another (a reused component) reads as idle, so a retry
  // can never post one artefact's spec to another.
  const owner = `${sessionId}\u0000${view.exhibit_id}`;
  const [held, setHeld] = useState<{ owner: string; state: ReviseState }>({ owner, state: IDLE });
  const state = held.owner === owner ? held.state : IDLE;
  const setState = (next: ReviseState): void => setHeld({ owner, state: next });

  /** Post one revision; on a 409 the edit is held as `stale`. `onError` decides other failures. */
  const write = async (
    parentRevision: number,
    spec: RawExhibitSpec,
    changeNote: string,
    options: SaveOptions,
    onError: (message: string) => void,
  ): Promise<boolean> => {
    // The service is the authority on a spec and will say so in its own words; this catches an
    // edit *this app* built wrong before it is reported to the chemist as a refusal.
    if (!isSpec(spec)) {
      onError('This edit could not be turned into an artefact.');
      return false;
    }
    setState({ status: 'saving' });
    try {
      const saved = await api.postExhibitRevision(
        sessionId,
        view.exhibit_id,
        { parentRevision, spec, changeNote, title: options.title },
        auth,
      );
      // The revision just written is the head: drawn at once rather than after a refetch, so the
      // old head never flashes and an Edit pressed now starts from the right base.
      queryClient.setQueryData(keys.exhibit(sessionId, view.exhibit_id, 0), saved);
      queryClient.setQueryData(keys.exhibit(sessionId, view.exhibit_id, saved.revision), saved);
      setState(IDLE);
      useExhibitPane.getState().setRevision(sessionId, view.exhibit_id, 0);
      // After the write settles, never before it — `api.decidePlan`'s argument.
      void refreshExhibitReads(sessionId, view.exhibit_id, { keepHead: true });
      return true;
    } catch (err) {
      if (err instanceof StaleRevisionError) {
        setState({
          status: 'stale',
          base: parentRevision,
          head: err.headRevision,
          spec,
          changeNote,
          options,
          problem: null,
          retrying: false,
        });
        void refreshExhibitReads(sessionId, view.exhibit_id);
        return false;
      }
      onError(messageOf(err, 'The revision could not be saved.'));
      return false;
    }
  };

  return {
    state,
    save: (spec, changeNote, base, options = {}) =>
      write(base, spec, changeNote, options, (message) => setState({ status: 'failed', message })),
    async retryOnHead() {
      if (state.status !== 'stale') return false;
      const stale = state;
      // A failure here keeps the edit: the chemist can try again or discard it, but it is not lost.
      const keep = (problem: string): void => setState({ ...stale, problem, retrying: false });
      setState({ ...stale, problem: null, retrying: true });
      let head: ExhibitView;
      try {
        head = await api.getExhibit(sessionId, view.exhibit_id, auth);
      } catch (err) {
        keep(messageOf(err, 'The artefact could not be re-read.'));
        return false;
      }
      let spec = stale.spec;
      if (stale.options.replay) {
        const replayed = stale.options.replay(head);
        if (!replayed) {
          keep(
            `Your change no longer fits revision ${head.revision}: what it edited was moved, removed or linked to a tool result. Discard it and edit the latest revision.`,
          );
          return false;
        }
        spec = replayed;
      }
      return write(head.revision, spec, stale.changeNote, stale.options, keep);
    },
    discard() {
      setState(IDLE);
      useExhibitPane.getState().setRevision(sessionId, view.exhibit_id, 0);
    },
    reset() {
      setState(IDLE);
    },
  };
}
