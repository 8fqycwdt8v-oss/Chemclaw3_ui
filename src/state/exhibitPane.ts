/**
 * The artefact pane's state: open, what it shows, width. Bodies live in React Query
 * (`keys.exhibits`, `keys.exhibit`); this holds only the reader's choices.
 *
 * Width is per account (`oid`-partitioned key, re-pointed by `hydrateExhibitPaneForAccount`); only
 * the width is persisted.
 *
 * Auto-open: an artefact the agent creates during a turn opens the pane, unless the reader closed
 * it during that conversation's turn. `turnStarted` re-arms; `close` disarms. Per conversation, so
 * a turn starting in another one neither re-arms nor is silenced by a close made here.
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { MAX_EXHIBIT_REFS, type ExhibitRef } from '../../shared/exhibitConstants.ts';

/**
 * The column's bounds in CSS pixels, leaving the transcript its reading measure; published as
 * `aria-valuemin`/`aria-valuemax`.
 */
export const PANE_MIN_PX = 300;
export const PANE_MAX_PX = 760;
export const PANE_DEFAULT_PX = 420;
/** What the column always leaves the transcript, whatever width was stored. */
export const TRANSCRIPT_MIN_PX = 480;
/** One arrow-key press. Shift+arrow moves four of these, the common "large step" convention. */
export const PANE_STEP_PX = 16;

export const clampWidth = (px: number): number =>
  Math.round(Math.min(PANE_MAX_PX, Math.max(PANE_MIN_PX, Number.isFinite(px) ? px : 0)));

/** Tailwind's `lg`, where the pane is a column; below it the pane is a sheet. */
const WIDE = '(min-width: 64rem)';
const narrowNow = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  !window.matchMedia(WIDE).matches;

/** What "Ask about this" did, so the pane can say it. */
export type AddRefResult = 'added' | 'updated' | 'present' | 'full';

/** Which half of the right column is showing. */
export type PaneTab = 'artefacts' | 'index';

interface ExhibitPaneState {
  /** Whether the column is showing the pane, at `lg` and wider. */
  open: boolean;
  /**
   * Whether the sheet shows it below `lg`. Separate so auto-open never slides a sheet over a phone
   * screen; a deliberate Open sets both.
   */
  sheetOpen: boolean;
  tab: PaneTab;
  /**
   * The artefact in front per session, and the revision picked on it (`0` is the head), so neither
   * leaks across sessions or artefacts (`revisionShown`).
   */
  focus: Record<string, PaneFocus>;
  /**
   * Set by a close and cleared at the start of that conversation's next turn — see the module
   * docstring. Keyed by conversation id.
   */
  dismissedThisTurn: Record<string, boolean>;
  /** Persisted, per account. */
  widthPx: number;
  /** Artefacts to attach to the next message, per conversation (`exhibit_refs`). Not persisted. */
  refs: Record<string, ExhibitRef[]>;
  /**
   * A deliberate open (a card's Open, a "My artefacts" row, the toggle) asked for focus to move into
   * the pane; the artefact's heading takes it once drawn (`takeFocusRequest`). An auto-open never
   * moves focus away from what the reader is typing.
   */
  focusRequested: boolean;

  /** Open the pane on one artefact — a card's Open, a "My artefacts" row. Never auto. */
  show: (sessionId: string, exhibitId: string, revision?: number) => void;
  /**
   * Open the pane where it was; a session with no focus is pinned to `fallback` so reordering
   * cannot swap the document.
   */
  reveal: (sessionId: string, fallback: string) => void;
  /**
   * The reader closed it while looking at `conversationId` (`null`: none). Disarms that
   * conversation's auto-open until its next turn.
   */
  close: (conversationId: string | null) => void;
  setTab: (tab: PaneTab) => void;
  /** Show `revision` of one artefact in one session (`0` is the head). */
  setRevision: (sessionId: string, exhibitId: string, revision: number) => void;
  /**
   * Make `exhibitId` the focus unless it already is, so a fallback becomes a choice that list
   * reordering cannot change.
   */
  pin: (sessionId: string, exhibitId: string) => void;
  setWidth: (px: number) => void;
  /** A turn began in `conversationId`: its auto-open is re-armed. */
  turnStarted: (conversationId: string) => void;
  /**
   * The agent created an artefact in `conversationId`: open on it unless closed this turn. Returns
   * whether it opened.
   */
  autoOpen: (sessionId: string, exhibitId: string, conversationId: string) => boolean;
  /**
   * The agent began drafting a document: open the column under the same rule (no focus to set yet).
   * Returns whether it opened.
   */
  openForDraft: (conversationId: string) => boolean;
  /** Put `exhibitId` in front for `sessionId` without opening anything — a turn's new artefact in
   *  a conversation that is not on screen, waiting for the reader to come back to it. */
  focusOnly: (sessionId: string, exhibitId: string) => void;
  /**
   * Add an artefact chip to a conversation's composer. The same artefact at another revision
   * replaces its chip (the reader is asking about what they see now); a full strip refuses.
   */
  addRef: (conversationId: string, ref: ExhibitRef) => AddRefResult;
  /** Whether focus was asked for, clearing the request. */
  takeFocusRequest: () => boolean;
  /** A conversation was deleted: its chips and its session's focus go with it. */
  dropConversation: (conversationId: string, sessionId: string | null) => void;
  /**
   * An artefact was deleted: it is no longer in front of `sessionId`, and no conversation holds a
   * chip for it. The pane then falls back to the first one the list still has.
   */
  forgetExhibit: (sessionId: string, exhibitId: string) => void;
  /** Every conversation was deleted. */
  dropAll: () => void;
  removeRef: (conversationId: string, exhibitId: string) => void;
  /** A refused message's chips, put back — only where none have been attached since. */
  restoreRefs: (conversationId: string, refs: readonly ExhibitRef[]) => void;
  /** The chips went out with a message; the composer starts clean. */
  clearRefs: (conversationId: string) => void;
}

/** What the pane holds in front for one session. */
export interface PaneFocus {
  exhibitId: string;
  /** `0` is the head. */
  revision: number;
}

/** The artefact in front for a session, or `null` when nothing was chosen there yet. */
export const focusOf = (s: Pick<ExhibitPaneState, 'focus'>, sessionId: string): PaneFocus | null =>
  s.focus[sessionId] ?? null;

/** The revision to show of `exhibitId`: the one picked on that artefact, or the head. */
export const revisionShown = (
  s: Pick<ExhibitPaneState, 'focus'>,
  sessionId: string,
  exhibitId: string,
): number => {
  const f = focusOf(s, sessionId);
  return f && f.exhibitId === exhibitId ? f.revision : 0;
};

const NO_REFS: ExhibitRef[] = [];

/** The refs waiting in one conversation's composer — a stable empty array when there are none, so
 *  a selector that reads it does not mint a new snapshot on every render. */
export const refsOf = (s: Pick<ExhibitPaneState, 'refs'>, conversationId: string): ExhibitRef[] =>
  s.refs[conversationId] ?? NO_REFS;

/** The base of the persisted key; the account's `oid` is appended. */
export const PANE_STORAGE_BASE = 'chemclaw3.exhibit-pane.v1';

export const paneStorageKey = (oid: string | null | undefined): string =>
  `${PANE_STORAGE_BASE}.${oid ?? 'anon'}`;

/**
 * `localStorage` with every failure swallowed: this store writes at every turn start, and a storage
 * error must not break sending.
 */
const storage = createJSONStorage<{ widthPx: number }>(() => ({
  getItem(name) {
    try {
      return localStorage.getItem(name);
    } catch {
      return null;
    }
  },
  setItem(name, value) {
    try {
      localStorage.setItem(name, value);
    } catch {
      // Unremembered, not broken.
    }
  },
  removeItem(name) {
    try {
      localStorage.removeItem(name);
    } catch {
      // As above.
    }
  },
}));

export const useExhibitPane = create<ExhibitPaneState>()(
  persist(
    (set, get) => ({
      open: false,
      sheetOpen: false,
      tab: 'artefacts',
      focus: {},
      dismissedThisTurn: {},
      widthPx: PANE_DEFAULT_PX,
      refs: {},
      focusRequested: false,

      // `sheetOpen` only where the sheet is the pane: set on a wide screen, it would slide a modal
      // sheet open by itself the next time the window is made narrow.
      show(sessionId, exhibitId, revision = 0) {
        set((s) => ({
          open: true,
          sheetOpen: narrowNow(),
          tab: 'artefacts',
          focusRequested: true,
          focus: { ...s.focus, [sessionId]: { exhibitId, revision } },
        }));
      },
      reveal(sessionId, fallback) {
        set((s) => ({
          open: true,
          sheetOpen: narrowNow(),
          focusRequested: true,
          focus: s.focus[sessionId]
            ? s.focus
            : { ...s.focus, [sessionId]: { exhibitId: fallback, revision: 0 } },
        }));
      },
      close(conversationId) {
        set((s) => ({
          open: false,
          sheetOpen: false,
          ...(conversationId
            ? { dismissedThisTurn: { ...s.dismissedThisTurn, [conversationId]: true } }
            : {}),
        }));
      },
      setTab(tab) {
        set({ tab });
      },
      setRevision(sessionId, exhibitId, revision) {
        set((s) => ({
          focus: {
            ...s.focus,
            [sessionId]: { exhibitId, revision: Math.max(0, Math.trunc(revision)) },
          },
        }));
      },
      pin(sessionId, exhibitId) {
        if (get().focus[sessionId]?.exhibitId === exhibitId) return;
        set((s) => ({ focus: { ...s.focus, [sessionId]: { exhibitId, revision: 0 } } }));
      },
      focusOnly(sessionId, exhibitId) {
        set((s) => ({ focus: { ...s.focus, [sessionId]: { exhibitId, revision: 0 } } }));
      },
      setWidth(px) {
        set({ widthPx: clampWidth(px) });
      },
      turnStarted(conversationId) {
        set((s) => {
          if (!s.dismissedThisTurn[conversationId]) return {};
          const { [conversationId]: _re, ...rest } = s.dismissedThisTurn;
          return { dismissedThisTurn: rest };
        });
      },
      autoOpen(sessionId, exhibitId, conversationId) {
        if (get().dismissedThisTurn[conversationId]) return false;
        // The column only — see `sheetOpen`.
        set((s) => ({
          open: true,
          tab: 'artefacts',
          focus: { ...s.focus, [sessionId]: { exhibitId, revision: 0 } },
        }));
        return true;
      },
      openForDraft(conversationId) {
        if (get().dismissedThisTurn[conversationId]) return false;
        set({ open: true, tab: 'artefacts' });
        return true;
      },
      addRef(conversationId, ref) {
        const current = refsOf(get(), conversationId);
        const held = current.find((r) => r.exhibit_id === ref.exhibit_id);
        if (held) {
          if (held.revision === ref.revision) return 'present';
          set((s) => ({
            refs: {
              ...s.refs,
              [conversationId]: current.map((r) => (r === held ? ref : r)),
            },
          }));
          return 'updated';
        }
        if (current.length >= MAX_EXHIBIT_REFS) return 'full';
        set((s) => ({ refs: { ...s.refs, [conversationId]: [...current, ref] } }));
        return 'added';
      },
      takeFocusRequest() {
        if (!get().focusRequested) return false;
        set({ focusRequested: false });
        return true;
      },
      dropConversation(conversationId, sessionId) {
        set((s) => {
          const refs = { ...s.refs };
          delete refs[conversationId];
          const focus = { ...s.focus };
          if (sessionId) delete focus[sessionId];
          return { refs, focus };
        });
      },
      forgetExhibit(sessionId, exhibitId) {
        set((s) => {
          const focus = { ...s.focus };
          if (focus[sessionId]?.exhibitId === exhibitId) delete focus[sessionId];
          const refs = Object.fromEntries(
            Object.entries(s.refs).map(([conversation, held]) => [
              conversation,
              held.filter((ref) => ref.exhibit_id !== exhibitId),
            ]),
          );
          return { focus, refs };
        });
      },
      dropAll() {
        set({ refs: {}, focus: {} });
      },
      removeRef(conversationId, exhibitId) {
        set((s) => ({
          refs: {
            ...s.refs,
            [conversationId]: refsOf(s, conversationId).filter((r) => r.exhibit_id !== exhibitId),
          },
        }));
      },
      restoreRefs(conversationId, refs) {
        if (refsOf(get(), conversationId).length > 0 || refs.length === 0) return;
        set((s) => ({ refs: { ...s.refs, [conversationId]: [...refs] } }));
      },
      clearRefs(conversationId) {
        set((s) => {
          const next = { ...s.refs };
          delete next[conversationId];
          return { refs: next };
        });
      },
    }),
    {
      name: paneStorageKey(null),
      version: 1,
      storage,
      // The width alone — see the module docstring for why nothing else outlives the page.
      partialize: (s) => ({ widthPx: s.widthPx }),
      // A stored width from an older bound, or hand-edited, is clamped rather than trusted.
      merge: (persisted, current) => {
        const stored = (persisted as { widthPx?: unknown } | undefined)?.widthPx;
        return typeof stored === 'number' && Number.isFinite(stored)
          ? { ...current, widthPx: clampWidth(stored) }
          : current;
      },
      // Not before the account is known — `chatStore`'s reason, one store over.
      skipHydration: true,
    },
  ),
);

let hydratedName: string | null = null;

/** Point the persisted width at this account's slot and read it, once per account. */
export function hydrateExhibitPaneForAccount(oid: string | null | undefined): void {
  const name = paneStorageKey(oid);
  if (hydratedName === name) return;
  hydratedName = name;
  useExhibitPane.persist.setOptions({ name });
  void useExhibitPane.persist.rehydrate();
}
