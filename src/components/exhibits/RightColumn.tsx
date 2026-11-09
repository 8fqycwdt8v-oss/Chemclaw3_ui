/**
 * What sits to the right of the transcript: the entity rail, or the artefact pane that contains it.
 *
 * The decision is made here, eagerly, from one cheap read (`useSessionExhibits`), so that the pane
 * itself — the views, the editors, the export menu — can stay in a chunk of its own that a
 * conversation without artefacts never downloads. `check:bundle` budgets the first load, and the
 * pane is not part of it.
 *
 * **The rail is the default and stays exactly what it was.** The pane replaces it only when all of
 * these hold: there is a pane to show (`visible` — artefacts on, or off with some already written,
 * which shows them **read-only**: the contract's hardening item 6), this conversation has at least
 * one, the screen is wide enough for a column, and the reader has the pane open. Closing the pane puts the rail back; the top bar's toggle brings the
 * pane back. Below `lg` the column does not exist at all and the pane is a sheet, opened from the
 * top bar — the same arrangement the rail has had since it stopped being a phone-sized absence.
 *
 * The Suspense fallback is the rail itself rather than a spinner: while the chunk arrives the reader
 * sees the column they had a moment ago, not an empty one.
 */

import { lazy, Suspense } from 'react';
import { Shapes, TriangleAlert } from 'lucide-react';
import { useExhibitPane } from '../../state/exhibitPane.ts';
import { useChatStore } from '../../state/chatStore.ts';
import { createDraftOf, useExhibitDrafts } from '../../state/exhibitDrafts.ts';
import { EntityRail } from '../EntityRail.tsx';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Loading } from '@/components/chem/Feedback';
import { PANE_TOGGLE_ID, useSessionExhibits, useWideScreen } from './useExhibits.ts';

/**
 * Escape inside a field of the sheet belongs to the field (a cell edit's cancel), not to the sheet:
 * closing the whole sheet there would also take the edit away from the reader.
 */
function keepEscapeInFields(event: KeyboardEvent): void {
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) event.preventDefault();
}

const loadPane = () => import('./ExhibitPane.tsx');
const PaneColumn = lazy(() => loadPane().then((m) => ({ default: m.ExhibitPaneColumn })));
const PaneBody = lazy(() => loadPane().then((m) => ({ default: m.PaneBody })));

/**
 * Whether the agent is drafting a *new* document in this session right now (wave 2).
 *
 * A draft counts as something the pane can hold before the session has a single artefact: the
 * first report of a conversation is exactly the one worth watching being written, and "no
 * artefacts yet" would otherwise keep the column on the rail until the tool had finished.
 */
function useDrafting(sessionId: string | null): boolean {
  return useExhibitDrafts((s) => (sessionId ? createDraftOf(s, sessionId) !== null : false));
}

export function RightColumn({
  conversationId,
}: {
  conversationId: string;
}): React.JSX.Element | null {
  const { sessionId, visible, readOnly, exhibits } = useSessionExhibits(conversationId);
  const open = useExhibitPane((s) => s.open);
  const wide = useWideScreen();
  const drafting = useDrafting(sessionId);

  if (!wide || !visible || !sessionId || (exhibits.length === 0 && !drafting) || !open) {
    return <EntityRail conversationId={conversationId} />;
  }
  return (
    <Suspense fallback={<EntityRail conversationId={conversationId} />}>
      <PaneColumn
        conversationId={conversationId}
        sessionId={sessionId}
        exhibits={exhibits}
        readOnly={readOnly}
      />
    </Suspense>
  );
}

/**
 * The top bar's way to the pane: a toggle beside the transcript at `lg`, a sheet below it.
 *
 * Absent whenever the pane could not hold anything — artefacts off with none written, or none yet —
 * so nobody is offered a control that opens an empty drawer, which is `EntityRailTrigger`'s rule.
 */
export function ExhibitPaneTrigger({
  conversationId,
}: {
  conversationId: string;
}): React.JSX.Element | null {
  const { sessionId, visible, readOnly, exhibits, error, retry } =
    useSessionExhibits(conversationId);
  const open = useExhibitPane((s) => s.open);
  const sheetOpen = useExhibitPane((s) => s.sheetOpen);
  const wide = useWideScreen();
  const drafting = useDrafting(sessionId);

  // A list that failed is said, not hidden: otherwise the pane, this toggle and every card's Open
  // vanish with no word about why.
  if (error && sessionId && exhibits.length === 0) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="text-warn-ink"
        title={`Artefacts could not be loaded: ${error.message}`}
        aria-label="Artefacts could not be loaded. Retry"
        onClick={retry}
      >
        <TriangleAlert aria-hidden />
        <span className="text-xs">Retry</span>
      </Button>
    );
  }
  if (!visible || !sessionId || (exhibits.length === 0 && !drafting)) return null;
  // A document being written counts: it is what the pane would show.
  const count = exhibits.length + (drafting ? 1 : 0);
  const label = `Artefacts (${count})`;
  // Open where it was, or — with nothing listed yet, only a draft — open on the draft.
  const reveal = (): void => {
    const first = exhibits[0]?.exhibit_id;
    if (first) useExhibitPane.getState().reveal(sessionId, first);
    else useExhibitPane.setState({ open: true, sheetOpen: true, tab: 'artefacts' });
  };

  if (wide) {
    return (
      // One fixed name with `aria-pressed` for the state: a label that also flipped between Show and
      // Hide would announce the state twice, in contradiction once pressed.
      <Button
        id={PANE_TOGGLE_ID}
        variant="ghost"
        size="sm"
        aria-pressed={open}
        // Ends in the visible count, as the name a speech-input user says must contain what is seen.
        aria-label={`Artefacts: ${count}`}
        onClick={() =>
          open ? useExhibitPane.getState().close(useChatStore.getState().activeId) : reveal()
        }
      >
        <Shapes aria-hidden />
        <span className="text-xs">{count}</span>
      </Button>
    );
  }

  return (
    <Sheet
      open={sheetOpen}
      onOpenChange={(next) => {
        if (next) reveal();
        else useExhibitPane.getState().close(useChatStore.getState().activeId);
      }}
    >
      <SheetTrigger asChild>
        <Button id={PANE_TOGGLE_ID} variant="ghost" size="icon-sm" aria-label={label}>
          <Shapes />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        title="Artefacts"
        className="w-[min(36rem,95vw)] p-0"
        onEscapeKeyDown={keepEscapeInFields}
      >
        {/* The sheet's content mounts only while it is open, so the pane's chunk is fetched the
            first time somebody opens it and never for a reader who does not. */}
        <div className="flex min-h-0 flex-1 flex-col pt-10">
          <Suspense fallback={<Loading className="p-3">Opening the artefacts…</Loading>}>
            <PaneBody
              conversationId={conversationId}
              sessionId={sessionId}
              exhibits={exhibits}
              readOnly={readOnly}
              // Handing an artefact to the composer closes the sheet: the message being written is
              // behind it, which is `NoteSheet`'s rule for a structure.
              onAsked={() => useExhibitPane.setState({ sheetOpen: false })}
              onClose={() => useExhibitPane.getState().close(conversationId)}
            />
          </Suspense>
        </div>
      </SheetContent>
    </Sheet>
  );
}
