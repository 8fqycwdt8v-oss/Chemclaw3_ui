/**
 * The right column when the conversation has artefacts: tabs **Artefacts | Index** (the entity
 * rail's `RailBody`, unchanged). Lazily loaded by `RightColumn.tsx`. An `<aside>` beside `<main>`,
 * not inside it. Deployments with artefacts off render the plain rail.
 *
 * One artefact's header: title and kind, a revision picker (`r3 · agent · 14:02`), Compare (the
 * service's diff in `RevisionDiff`), Export (service formats plus SDF/SVG made here), Print, "Ask
 * about this" (a composer chip), and promotions (save as note, make a protocol) sent as requests to
 * the agent.
 */

import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import { Tabs } from 'radix-ui';
import {
  AtSign,
  Download,
  GitCompare,
  MoreHorizontal,
  Pencil,
  Printer,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext.tsx';
import { api } from '../../api/client.ts';
import { keys, queryClient, useApiQuery } from '../../api/queryClient.ts';
import { exhibitDiffQuery, exhibitQuery, exhibitRevisionsQuery } from '../../api/queries.ts';
import { useChatStore } from '../../state/chatStore.ts';
import { prefill } from '../../state/composerEvents.ts';
import {
  PANE_MIN_PX,
  TRANSCRIPT_MIN_PX,
  focusOf,
  revisionShown,
  useExhibitPane,
  type AddRefResult,
} from '../../state/exhibitPane.ts';
import { MAX_EXHIBIT_REFS } from '../../../shared/exhibitConstants.ts';
import { createDraftOf, reviseDraftOf, useExhibitDrafts } from '../../state/exhibitDrafts.ts';
import { hasUnsavedEdit, useExhibitEdits } from '../../state/exhibitEdits.ts';
import { rdkitAvailable } from '../../chem/rdkit.ts';
import { saveBlob } from '../../lib/download.ts';
import {
  EXPORT_FORMATS,
  type ExhibitHeader,
  type ExhibitRevision,
  type ExhibitView,
  type ExportFormat,
} from '../../../shared/exhibits.ts';
import { RevisionDiff } from '../RevisionDiff.tsx';
import { RailBody, useSubjectCount } from '../EntityRail.tsx';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState, Loading } from '@/components/chem/Feedback';
import { cn } from '@/lib/utils';
import { KindIcon, UNTITLED, editedBy, kindLabel } from './kind.tsx';
import { RebasePrompt } from './RebasePrompt.tsx';
import { DeleteExhibit, canDeleteExhibit } from './DeleteExhibit.tsx';
import { Resizer } from './Resizer.tsx';
import { fileStem, sdfOf, svgFileOf } from './exports.ts';
import { ChartView } from './views/ChartView.tsx';
import { DocumentView } from './views/DocumentView.tsx';
import { DraftView } from './views/DraftView.tsx';
import { GeometryView } from './views/GeometryView.tsx';
import { LinkView } from './views/LinkView.tsx';
import { ResultView } from './views/ResultView.tsx';
import { StructuresView } from './views/StructuresView.tsx';
import { TableView } from './views/TableView.tsx';
import { GoneSourcesStrip } from './Provenance.tsx';
import { goneBindings } from './bindings.ts';
import { focusPaneToggle } from './useExhibits.ts';
import { useRevise } from './useRevise.ts';

/** The HTML view in its own chunk; few conversations hold an `html` artefact. */
const HtmlView = lazy(() =>
  import('./views/HtmlView.tsx').then((module) => ({ default: module.HtmlView })),
);

/** What every half of the pane is handed. The list is the shell's — one read, shared. */
export interface PaneProps {
  conversationId: string;
  sessionId: string;
  exhibits: ExhibitHeader[];
  /**
   * Artefacts are off but this conversation has some: view, compare, export and print only — no
   * edit, Detach, "Ask about this" or promotion.
   */
  readOnly?: boolean;
}

export const FORMAT_LABEL: Record<ExportFormat, string> = {
  md: 'Markdown (.md)',
  csv: 'CSV (.csv)',
  smi: 'SMILES (.smi)',
  xyz: 'XYZ coordinates (.xyz)',
  // Saved as `.html.txt`: opened as a page outside the sandbox, its scripts would run.
  html: 'HTML source (.html.txt) — runs its scripts if opened as a web page',
};

/** The saved filename: the service's own, except `html`, saved as `<stem>.html.txt`. */
export function savedName(format: ExportFormat, served: string, stem: string): string {
  if (format !== 'html') return served;
  const base = served.replace(/\.html?(\.txt)?$/i, '') || stem;
  return `${base}.html.txt`;
}

/** `14:02` in local time, 24-hour, or nothing for an unreadable timestamp. */
function clock(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ''
    : at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

/**
 * One revision as the picker names it: `r3 · agent · 14:02` — the author ("you" for the reader)
 * answers whose numbers these are.
 */
export function revisionLabel(revision: ExhibitRevision, viewer: string | null): string {
  const who =
    revision.author_kind === 'agent'
      ? 'agent'
      : viewer && revision.author === viewer
        ? 'you'
        : revision.author || 'a person';
  return [`r${revision.revision}`, who, clock(revision.created_at)].filter(Boolean).join(' · ');
}

/**
 * The `unverified_figures` warning, above the view: figures no tool returned, "unchecked, not
 * necessarily wrong" (a derived figure is flagged too).
 */
export function UnverifiedStrip({
  figures,
}: {
  figures: readonly string[];
}): React.JSX.Element | null {
  if (figures.length === 0) return null;
  return (
    <p
      role="note"
      className="flex items-start gap-2 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-xs text-warn-ink"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>
        Not found in any tool result this session (unchecked — not necessarily wrong):{' '}
        <span className="font-mono">{figures.join(', ')}</span>
      </span>
    </p>
  );
}

/** The body of one revision, by its spec's kind. */
function Body({
  sessionId,
  view,
  editable,
  chartRef,
  onUsed,
}: {
  sessionId: string;
  view: ExhibitView;
  /** The head of a deployment that writes artefacts: the one place editing is offered. Handed to
   *  the views as their `isHead`, which is the only thing they gate an edit on. */
  editable: boolean;
  chartRef: React.Ref<HTMLDivElement>;
  /** Something from the view went to the composer (the sheet closes over it). */
  onUsed?: () => void;
}): React.JSX.Element {
  const spec = view.spec;
  if (!spec) {
    // A spec this build cannot read: said, not half-drawn. The history, the comparison and the
    // service's exports all still work, because none of them needs the shape.
    return (
      <EmptyState title="This build cannot show this artefact's content" className="py-6">
        Its revision history, its comparisons and its downloads still work. Reloading after the app
        updates may be enough.
      </EmptyState>
    );
  }
  switch (spec.kind) {
    case 'document':
      return <DocumentView sessionId={sessionId} view={view} spec={spec} isHead={editable} />;
    case 'table':
      return <TableView sessionId={sessionId} view={view} spec={spec} isHead={editable} />;
    case 'structures':
      return (
        <StructuresView
          sessionId={sessionId}
          view={view}
          spec={spec}
          isHead={editable}
          onUsed={onUsed}
        />
      );
    case 'chart':
      return (
        <ChartView ref={chartRef} sessionId={sessionId} view={view} spec={spec} isHead={editable} />
      );
    case 'result':
      return <ResultView sessionId={sessionId} spec={spec} onUsed={onUsed} />;
    case 'link':
      return <LinkView sessionId={sessionId} spec={spec} onUsed={onUsed} />;
    case 'geometry':
      return <GeometryView view={view} spec={spec} />;
    case 'html':
      return (
        <Suspense fallback={<Loading>Preparing the sandboxed preview…</Loading>}>
          <HtmlView view={view} spec={spec} />
        </Suspense>
      );
  }
}

/** The export menu: the service's formats for this kind, plus what this browser makes itself. */
function ExportMenu({
  sessionId,
  view,
  chartRef,
  onProblem,
}: {
  sessionId: string;
  view: ExhibitView;
  chartRef: React.RefObject<HTMLDivElement | null>;
  onProblem: (message: string | null) => void;
}): React.JSX.Element | null {
  const { auth } = useAuth();
  // One export at a time: a slow one otherwise invites a second click and a second download.
  const [busy, setBusy] = useState(false);
  const kind = view.spec?.kind ?? view.kind;
  const server = EXPORT_FORMATS[kind as keyof typeof EXPORT_FORMATS] ?? [];
  const stem = fileStem(view.title, view.exhibit_id);
  const sdf = view.spec?.kind === 'structures';
  const svg = view.spec?.kind === 'chart';
  if (server.length === 0 && !sdf && !svg) return null;

  /** Run one export with the menu disabled, and say any failure rather than drop it. */
  const run = async (make: () => Promise<void>, fallback: string): Promise<void> => {
    onProblem(null);
    setBusy(true);
    try {
      await make();
    } catch (err) {
      onProblem(err instanceof Error && err.message ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  };

  const fromServer = (format: ExportFormat): Promise<void> =>
    run(async () => {
      const file = await api.exportExhibit(sessionId, view.exhibit_id, format, auth, view.revision);
      // HTML is saved as text and typed as text: a browser that ignores the file name and opens
      // the blob must show source, not render a page.
      const blob =
        format === 'html' ? new Blob([file.blob], { type: 'text/plain;charset=utf-8' }) : file.blob;
      saveBlob(blob, savedName(format, file.filename, stem));
    }, 'The download failed.');

  const asSdf = (): Promise<void> =>
    run(async () => {
      if (view.spec?.kind !== 'structures') return;
      if (!(await rdkitAvailable())) {
        onProblem(
          'The structure toolkit did not load in this browser, so an SDF cannot be made here. The SMILES download still works.',
        );
        return;
      }
      const made = await sdfOf(view.spec.items);
      if ('unreadable' in made) {
        onProblem(
          `No SDF was written: RDKit could not read ${made.unreadable.length} of the structures (${made.unreadable.slice(0, 3).join(', ')}${made.unreadable.length > 3 ? ', …' : ''}). The SMILES download has all of them.`,
        );
        return;
      }
      saveBlob(new Blob([made.sdf], { type: 'chemical/x-mdl-sdfile' }), `${stem}.sdf`);
    }, 'No SDF was written: the structure toolkit failed. The SMILES download still works.');

  const asSvg = (): void => {
    onProblem(null);
    const drawing = chartRef.current?.querySelector('svg');
    if (!drawing) {
      onProblem('The chart is not on screen to export.');
      return;
    }
    saveBlob(new Blob([svgFileOf(drawing)], { type: 'image/svg+xml' }), `${stem}.svg`);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="xs" disabled={busy} aria-busy={busy}>
          <Download aria-hidden className="size-3.5" />
          {busy ? 'Preparing…' : 'Export'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {server.map((format) => (
          <DropdownMenuItem key={format} onSelect={() => void fromServer(format)}>
            {FORMAT_LABEL[format]}
          </DropdownMenuItem>
        ))}
        {sdf && (
          <DropdownMenuItem onSelect={() => void asSdf()}>SDF (.sdf), made here</DropdownMenuItem>
        )}
        {svg && <DropdownMenuItem onSelect={asSvg}>SVG (.svg), made here</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Compare: the revision on screen against an earlier one, through the service's diff. */
function Compare({
  sessionId,
  view,
  revisions,
  history,
  viewer,
}: {
  sessionId: string;
  view: ExhibitView;
  revisions: ExhibitRevision[];
  /** The revision log's read: "nothing earlier" is said only once it has answered. */
  history: { pending: boolean; error: Error | null; retry: () => void };
  viewer: string | null;
}): React.JSX.Element {
  const { auth } = useAuth();
  const earlier = revisions.filter((r) => r.revision < view.revision);
  // Compare against the parent revision by default.
  const [from, setFrom] = useState(
    view.parent_revision > 0 ? view.parent_revision : (earlier.at(-1)?.revision ?? 0),
  );
  const fieldId = useId();
  const {
    data: diff,
    error,
    isPending,
  } = useApiQuery({
    ...exhibitDiffQuery(sessionId, view.exhibit_id, from, view.revision, auth),
    enabled: from > 0 && from < view.revision,
  });

  if (history.error && revisions.length === 0) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-danger-ink">
        The revision history could not be read: {history.error.message}
        <Button variant="outline" size="xs" onClick={history.retry}>
          Retry
        </Button>
      </p>
    );
  }
  if (history.pending && revisions.length === 0) {
    return <Loading size="xs">Reading the revision history…</Loading>;
  }
  if (earlier.length === 0) {
    return (
      <p className="text-xs text-ink-muted">
        Revision {view.revision} is the first, so there is nothing earlier to compare it with.
      </p>
    );
  }
  return (
    <section aria-label="Compare revisions" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label htmlFor={fieldId} className="text-ink-subtle">
          Compare revision {view.revision} with
        </label>
        <select
          id={fieldId}
          value={from}
          onChange={(e) => setFrom(Number(e.target.value))}
          className="rounded-md border border-border-subtle bg-surface-raised px-1.5 py-0.5 text-xs focus-ring"
        >
          {earlier.map((r) => (
            <option key={r.revision} value={r.revision}>
              {revisionLabel(r, viewer)}
            </option>
          ))}
        </select>
      </div>
      {isPending && !error && <Loading size="xs">Comparing…</Loading>}
      {error && <p className="text-xs text-danger-ink">{error.message}</p>}
      {diff && <RevisionDiff diff={diff} />}
    </section>
  );
}

/** Rename: a revision with the same stored spec and a new title, replayable onto a newer head. */
function RenameTitle({
  sessionId,
  view,
  onDone,
}: {
  sessionId: string;
  view: ExhibitView;
  onDone: () => void;
}): React.JSX.Element {
  const [title, setTitle] = useState(view.title);
  const revise = useRevise(sessionId, view);
  const fieldId = useId();
  const raw = view.raw_spec;
  const next = title.trim();

  const save = async (): Promise<void> => {
    if (!raw || !next || next === view.title) return;
    const ok = await revise.save(raw, `Renamed to “${next}”`, view.revision, {
      title: next,
      // A title touches nothing in the spec, so on a newer head it is that head's spec, renamed.
      replay: (head) => head.raw_spec,
    });
    if (ok) onDone();
  };

  if (revise.state.status === 'stale') {
    const stale = revise.state;
    return (
      <RebasePrompt
        sessionId={sessionId}
        exhibitId={view.exhibit_id}
        base={stale.base}
        head={stale.head}
        mode="apply"
        saving={stale.retrying}
        problem={stale.problem}
        onRetry={() => void revise.retryOnHead().then((ok) => ok && onDone())}
        onDiscard={() => {
          revise.discard();
          onDone();
        }}
      />
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label htmlFor={fieldId} className="sr-only">
        New title
      </label>
      <input
        id={fieldId}
        // The reader just asked to rename.
        // eslint-disable-next-line jsx-a11y/no-autofocus
        autoFocus
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onDone();
        }}
        className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-raised px-2 py-1 text-sm focus-ring"
      />
      <Button
        type="submit"
        size="xs"
        disabled={revise.state.status === 'saving' || !next || next === view.title}
      >
        {revise.state.status === 'saving' ? 'Saving…' : 'Rename'}
      </Button>
      <Button type="button" variant="outline" size="xs" onClick={onDone}>
        Cancel
      </Button>
      {revise.state.status === 'failed' && (
        <p role="alert" className="w-full text-xs text-danger-ink">
          {revise.state.message}
        </p>
      )}
    </form>
  );
}

/** What "Ask about this" says once pressed, by what `addRef` did. */
const ASKED: Record<AddRefResult, string> = {
  added: 'Attached to your next message.',
  updated: 'The attached artefact now points at this revision.',
  present: 'This revision is already attached to your next message.',
  full: `A message can carry at most ${MAX_EXHIBIT_REFS} artefacts; remove one above the message box first.`,
};

/** The picker's line for one revision: the label, then the change note when there is one. */
function pickerLine(revision: ExhibitRevision, viewer: string | null, head: number): string {
  const note = revision.change_note.trim();
  const shortNote = note.length > 40 ? `${note.slice(0, 39)}…` : note;
  return [
    revisionLabel(revision, viewer),
    shortNote ? ` — “${shortNote}”` : '',
    revision.revision === head ? ' (latest)' : '',
  ].join('');
}

/** One artefact: its header, its warnings, and its body at the revision picked. */
function ExhibitDetail({
  conversationId,
  sessionId,
  header,
  readOnly = false,
  onAsked,
}: {
  conversationId: string;
  sessionId: string;
  header: ExhibitHeader;
  readOnly?: boolean;
  /** The reader handed this artefact to the composer — the sheet closes so they can type. */
  onAsked?: () => void;
}): React.JSX.Element {
  const { auth, ready } = useAuth();
  const viewer = useChatStore((s) => s.viewer);
  // The revision picked on this artefact in this session, or the head (`revisionShown`).
  const revision = useExhibitPane((s) => revisionShown(s, sessionId, header.exhibit_id));
  const setRevision = (picked: number): void =>
    useExhibitPane.getState().setRevision(sessionId, header.exhibit_id, picked);
  // The agent rewriting this artefact right now: its new text is drawn over the body, under a
  // banner, until the `exhibit` frame lands the revision — unless the chemist holds an unsaved edit
  // of it, which is never swapped out (their save then meets the agent's revision as a 409).
  const revising = useExhibitDrafts((s) => reviseDraftOf(s, sessionId, header.exhibit_id));
  const editing = useExhibitEdits((s) => hasUnsavedEdit(s, sessionId, header.exhibit_id));
  const [comparing, setComparing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // A conversation with a `membership` is somebody else's; the reader owns the others.
  const isMember = useChatStore((s) => Boolean(s.conversations[conversationId]?.membership));
  const [printing, setPrinting] = useState(false);
  // Each message is held with the revision it was about, and shown only on that one.
  const [problemAt, setProblemAt] = useState<{ at: number; message: string } | null>(null);
  const [askedAt, setAskedAt] = useState<{ at: number; result: AddRefResult } | null>(null);
  const chartRef = useRef<HTMLDivElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const pickerId = useId();

  const {
    data: view,
    error,
    refetch,
    isFetching,
  } = useApiQuery({
    ...exhibitQuery(sessionId, header.exhibit_id, revision, auth),
    enabled: ready,
  });
  const {
    data: revisions = [],
    error: historyError,
    isPending: historyPending,
    refetch: refetchHistory,
  } = useApiQuery({
    ...exhibitRevisionsQuery(sessionId, header.exhibit_id, auth),
    enabled: ready,
  });

  // A deliberate open moves focus to the artefact's heading, once it is drawn.
  const drawn = view !== undefined;
  useEffect(() => {
    if (drawn && useExhibitPane.getState().takeFocusRequest()) headingRef.current?.focus();
  }, [drawn]);

  if (error) {
    return (
      <EmptyState title="This artefact could not be read" className="py-6">
        <span className="flex flex-col items-center gap-2">
          {error.message}
          <Button variant="outline" size="xs" disabled={isFetching} onClick={() => void refetch()}>
            {isFetching ? 'Trying again…' : 'Try again'}
          </Button>
        </span>
      </EmptyState>
    );
  }
  if (!view) return <Loading>Reading the artefact…</Loading>;

  const isHead = view.revision === view.head_revision;
  const edited = editedBy(view.author_kind, view.author, viewer);
  const shownRef = { exhibit_id: view.exhibit_id, revision: view.revision };
  // A message about one revision does not outlive it.
  const problem = problemAt?.at === view.revision ? problemAt.message : null;
  const asked = askedAt?.at === view.revision ? askedAt.result : null;
  const shownAt = view.revision;
  const setProblem = (message: string | null): void =>
    setProblemAt(message === null ? null : { at: shownAt, message });

  /** Attach this revision; true when the composer now holds it. */
  const attach = (): boolean => {
    const result = useExhibitPane.getState().addRef(conversationId, shownRef);
    setAskedAt({ at: shownAt, result });
    return result !== 'full';
  };
  const ask = (): void => {
    if (!attach()) return;
    onAsked?.();
    document.getElementById('composer-input')?.focus();
  };
  const promote = (request: string): void => {
    if (!attach()) return;
    prefill(request);
    onAsked?.();
  };

  /**
   * Print this artefact only: `data-print="document"` (which the print stylesheet keys on) is set
   * for one `window.print()` and removed, so printing the conversation still works.
   */
  const print = (): void => {
    setPrinting(true);
    window.setTimeout(() => {
      window.print();
      setPrinting(false);
    }, 0);
  };

  const canRename = !readOnly && isHead && view.raw_spec !== null;

  return (
    <article
      aria-labelledby={`${pickerId}-title`}
      data-print={printing ? 'document' : undefined}
      // The views lay out against the pane's width, not the window's.
      className="@container flex flex-col gap-3"
    >
      <header className="flex flex-col gap-2">
        {renaming && canRename ? (
          <RenameTitle sessionId={sessionId} view={view} onDone={() => setRenaming(false)} />
        ) : (
          <div className="flex items-start gap-2">
            <KindIcon kind={view.kind} className="mt-1 size-4 shrink-0 text-ink-subtle" />
            <h2
              id={`${pickerId}-title`}
              ref={headingRef}
              tabIndex={-1}
              className="min-w-0 flex-1 rounded-sm text-base font-semibold break-words focus-ring"
            >
              {view.title || UNTITLED}
            </h2>
            {canRename && (
              <Button
                variant="ghost"
                size="icon-xs"
                data-print="hide"
                aria-label={`Rename ${view.title || 'this artefact'}`}
                onClick={() => setRenaming(true)}
              >
                <Pencil />
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-muted">
          <Badge>{kindLabel(view.kind)}</Badge>
          {edited && <Badge tone="brand">{edited}</Badge>}
          {view.change_note && <span className="truncate">“{view.change_note}”</span>}
        </div>

        <div data-print="hide" className="flex flex-wrap items-center gap-1.5">
          <label htmlFor={pickerId} className="sr-only">
            Revision
          </label>
          <select
            id={pickerId}
            value={view.revision}
            onChange={(e) => {
              const picked = Number(e.target.value);
              setRevision(picked === view.head_revision ? 0 : picked);
              setComparing(false);
            }}
            className="max-w-full rounded-md border border-border-subtle bg-surface-raised px-1.5 py-0.5 text-xs focus-ring"
          >
            {(revisions.length > 0
              ? [...revisions].reverse()
              : [
                  {
                    revision: view.revision,
                    parent_revision: view.parent_revision,
                    author_kind: view.author_kind,
                    author: view.author,
                    change_note: view.change_note,
                    created_at: view.revision_created_at,
                    byte_size: 0,
                  },
                ]
            ).map((r) => (
              <option key={r.revision} value={r.revision}>
                {pickerLine(r, viewer, view.head_revision)}
              </option>
            ))}
          </select>
          <Button
            variant={comparing ? 'secondary' : 'outline'}
            size="xs"
            aria-pressed={comparing}
            onClick={() => setComparing((c) => !c)}
          >
            <GitCompare aria-hidden className="size-3.5" />
            Compare
          </Button>
          <ExportMenu
            sessionId={sessionId}
            view={view}
            chartRef={chartRef}
            onProblem={setProblem}
          />
          <Button variant="outline" size="xs" onClick={print}>
            <Printer aria-hidden className="size-3.5" />
            Print
          </Button>
          {!readOnly && (
            <Button variant="outline" size="xs" onClick={ask}>
              <AtSign aria-hidden className="size-3.5" />
              Ask about this
            </Button>
          )}
          {!readOnly && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-xs" aria-label="More for this artefact">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() =>
                    promote(
                      `Save the attached artefact “${view.title}” (revision ${view.revision}) as a knowledge note, citing what it rests on.`,
                    )
                  }
                >
                  Save as note
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() =>
                    promote(
                      `Draft an experiment protocol from the attached artefact “${view.title}” (revision ${view.revision}).`,
                    )
                  }
                >
                  Make a protocol
                </DropdownMenuItem>
                {canDeleteExhibit(view, viewer, isMember) && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-danger-ink focus:text-danger-ink"
                      onSelect={() => setDeleting(true)}
                    >
                      Delete…
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!readOnly && canDeleteExhibit(view, viewer, isMember) && (
            <DeleteExhibit
              sessionId={sessionId}
              view={view}
              revisionCount={Math.max(revisions.length, 1)}
              open={deleting}
              onOpenChange={setDeleting}
              onProblem={setProblem}
            />
          )}
        </div>
        {asked && (
          <p
            role={asked === 'full' ? 'alert' : 'status'}
            className={cn('text-2xs', asked === 'full' ? 'text-danger-ink' : 'text-ink-muted')}
          >
            {ASKED[asked]}
          </p>
        )}
        {readOnly ? (
          <p role="status" className="text-2xs text-ink-muted">
            Artefacts are turned off in this deployment, so this one is shown read-only: it can be
            read, compared, exported and printed, but not edited or handed to the agent.
          </p>
        ) : (
          !isHead && (
            <p role="status" className="text-2xs text-ink-muted">
              An earlier revision — the latest is revision {view.head_revision}. Editing is offered
              on the latest only.
            </p>
          )
        )}
        {problem && (
          <p role="alert" className="text-xs text-danger-ink">
            {problem}
          </p>
        )}
      </header>

      <UnverifiedStrip figures={view.unverified_figures} />
      <GoneSourcesStrip gone={goneBindings(view)} />

      {comparing && (
        <div data-print="hide" className="rounded-lg border border-border-subtle p-2">
          <Compare
            sessionId={sessionId}
            view={view}
            revisions={revisions}
            history={{
              pending: historyPending,
              error: historyError,
              retry: () => void refetchHistory(),
            }}
            viewer={viewer}
          />
        </div>
      )}

      {revising && isHead && editing && (
        <p role="status" className="rounded-lg bg-surface-sunken px-3 py-2 text-xs text-ink-muted">
          The agent is revising this artefact. Your edit is kept; saving it will show you what the
          agent changed first.
        </p>
      )}
      {revising && isHead && !editing ? (
        <DraftView draft={revising} revising />
      ) : (
        // Keyed on the revision, so an editor or a followed link never carries over to another one.
        <Body
          key={view.revision}
          sessionId={sessionId}
          view={view}
          editable={isHead && !readOnly}
          chartRef={chartRef}
          onUsed={onAsked}
        />
      )}
    </article>
  );
}

/** The Artefacts tab: which artefact, then that artefact. */
function ArtefactsTab({
  conversationId,
  sessionId,
  exhibits,
  readOnly,
  onAsked,
}: PaneProps & { onAsked?: () => void }): React.JSX.Element {
  const focus = useExhibitPane((s) => focusOf(s, sessionId));
  // A new document being written is what the pane shows while it is written: it is the artefact
  // this turn is making, and it has no id to focus until the tool has run. Not over an artefact
  // with an unsaved edit: then the draft is a line above it instead.
  const drafting = useExhibitDrafts((s) => createDraftOf(s, sessionId));
  const editingFocused = useExhibitEdits((s) =>
    focus ? hasUnsavedEdit(s, sessionId, focus.exhibitId) : false,
  );
  const pickerId = useId();
  const chosen = focus ? exhibits.find((x) => x.exhibit_id === focus.exhibitId) : undefined;
  const fallback = exhibits[0];
  // With nothing chosen, show the fallback and pin it, so reordering cannot swap the document under
  // a draft. A focus the list does not hold yet (a pin or an agent's create, opened before the list
  // refetched) is kept and the list asked again: pinning the fallback over it would show an older
  // artefact than the one just asked for.
  const missing = focus !== null && chosen === undefined ? focus.exhibitId : null;
  useEffect(() => {
    if (!drafting && focus === null && fallback) {
      useExhibitPane.getState().pin(sessionId, fallback.exhibit_id);
    }
  }, [drafting, focus, fallback, sessionId]);
  useEffect(() => {
    if (missing) {
      void queryClient.invalidateQueries({ queryKey: keys.exhibits(sessionId), exact: true });
    }
  }, [missing, sessionId]);
  if (drafting && !editingFocused) {
    return (
      <div className="flex flex-col gap-3 p-3">
        <DraftView draft={drafting} />
      </div>
    );
  }
  if (exhibits.length === 0) {
    return (
      <p className="p-3 text-sm text-ink-muted">
        No artefacts in this conversation yet. When the agent writes a report, a table or a figure,
        it appears here.
      </p>
    );
  }
  const focused = chosen ?? exhibits[0]!;

  return (
    <div className="flex flex-col gap-3 p-3">
      {drafting && editingFocused && (
        <p role="status" className="rounded-lg bg-surface-sunken px-3 py-2 text-xs text-ink-muted">
          The agent is writing a new document; it will be listed here when it is done.
        </p>
      )}
      {exhibits.length > 1 && (
        <div className="flex items-center gap-2 text-xs" data-print="hide">
          <label htmlFor={pickerId} className="shrink-0 text-ink-subtle">
            Artefact
          </label>
          <select
            id={pickerId}
            value={focused.exhibit_id}
            onChange={(e) => useExhibitPane.getState().pin(sessionId, e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-raised px-1.5 py-0.5 text-xs focus-ring"
          >
            {exhibits.map((x) => (
              <option key={x.exhibit_id} value={x.exhibit_id}>
                {x.title || UNTITLED} — {kindLabel(x.kind)}, r{x.head_revision}
              </option>
            ))}
          </select>
        </div>
      )}
      {/* Keyed on the artefact, so a switch resets the compare toggle rather than carrying it onto
          a different document. Unsaved edits live in `exhibitEdits` and survive the switch. */}
      <ExhibitDetail
        key={focused.exhibit_id}
        conversationId={conversationId}
        sessionId={sessionId}
        header={focused}
        readOnly={readOnly}
        onAsked={onAsked}
      />
    </div>
  );
}

/** The tabbed body, shared by the column and the sheet so the two cannot drift. */
export function PaneBody({
  conversationId,
  sessionId,
  exhibits,
  readOnly,
  onClose,
  onAsked,
}: PaneProps & { onClose?: () => void; onAsked?: () => void }): React.JSX.Element {
  const tab = useExhibitPane((s) => s.tab);
  const setTab = useExhibitPane((s) => s.setTab);
  const subjects = useSubjectCount(conversationId);

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(value) => setTab(value === 'index' ? 'index' : 'artefacts')}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex items-center gap-1 border-b border-border-subtle px-2 py-1.5">
        <Tabs.List aria-label="Artefacts and index" className="flex gap-1">
          {(['artefacts', 'index'] as const).map((value) => (
            <Tabs.Trigger
              key={value}
              value={value}
              className={cn(
                'rounded-md px-2 py-1 text-xs font-medium text-ink-muted focus-ring',
                'hover:text-ink data-[state=active]:bg-surface-sunken data-[state=active]:text-ink',
              )}
            >
              {value === 'artefacts' ? `Artefacts (${exhibits.length})` : `Index (${subjects})`}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {onClose && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="ml-auto"
            aria-label="Close the artefact pane"
            onClick={onClose}
          >
            <X />
          </Button>
        )}
      </div>
      <Tabs.Content value="artefacts" className="min-h-0 flex-1 overflow-y-auto focus-ring">
        <ArtefactsTab
          conversationId={conversationId}
          sessionId={sessionId}
          exhibits={exhibits}
          readOnly={readOnly}
          onAsked={onAsked}
        />
      </Tabs.Content>
      <Tabs.Content value="index" className="min-h-0 flex-1 overflow-y-auto p-3 focus-ring">
        {subjects === 0 ? (
          <p className="text-sm text-ink-muted">
            Nothing indexed yet — molecules, jobs and notes this conversation mentions appear here.
          </p>
        ) : (
          <RailBody conversationId={conversationId} />
        )}
      </Tabs.Content>
    </Tabs.Root>
  );
}

/** The column at `lg` and wider, at the reader's width, with the resizer on its leading edge. */
export function ExhibitPaneColumn(props: PaneProps): React.JSX.Element {
  const width = useExhibitPane((s) => s.widthPx);
  const setWidth = useExhibitPane((s) => s.setWidth);
  const id = useId();
  return (
    <aside
      id={id}
      aria-label="Artefacts"
      // The stored width is a wish: on a narrow window the transcript keeps its reading measure and
      // the pane gives way, however wide it was set on a bigger screen.
      style={{ width, maxWidth: `max(${PANE_MIN_PX}px, calc(100% - ${TRANSCRIPT_MIN_PX}px))` }}
      className="relative flex shrink-0 flex-col border-l border-border-subtle bg-surface-sunken"
    >
      <Resizer width={width} onResize={setWidth} controls={id} />
      <PaneBody
        {...props}
        onClose={() => {
          useExhibitPane.getState().close(useChatStore.getState().activeId);
          // The close button goes with the pane; focus goes back to what opens it again.
          focusPaneToggle();
        }}
      />
    </aside>
  );
}
