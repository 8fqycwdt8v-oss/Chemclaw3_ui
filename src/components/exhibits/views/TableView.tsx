/**
 * A table artefact: columns with units, rows of values, sortable, editable per cell.
 *
 * Values are agent-written or bound to a tool result. A bound cell shows a provenance marker and is
 * read-only until detached; every write starts from `raw_spec` so untouched bindings are sent back
 * verbatim. Units live only in the column header (`columns[].unit`), never inferred or appended to
 * a cell. Sorting is a view; edits address rows by spec index, so sorting never changes which row
 * is edited. Editing is head-only, through `useRevise`, so a 409 gets the same rebase prompt as
 * `DocumentView`.
 */

import { useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import {
  isBind as isBound,
  type ExhibitView,
  type TableCell,
  type TableColumn,
  type TableSpec,
} from '../../../../shared/exhibits.ts';
import { formatScientificNumber } from '../../../lib/format.ts';
import { DownloadCsv } from '../../../results/renderers.tsx';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { RebasePrompt } from '../RebasePrompt.tsx';
import { useRevise } from '../useRevise.ts';
import { ProvenanceMarker, SOURCE_GONE } from '../Provenance.tsx';
import {
  canDetach,
  detach,
  detachReplay,
  pathOf,
  provenanceAt,
  rawOf,
  type BoundTarget,
  type Provenance,
} from '../bindings.ts';

/** How many rows are drawn before the reader is asked — `FULL_ROW_LIMIT`'s argument in
 *  `results/renderers.tsx`, at the service's own cap of 2,000 rows. The CSV is always every row. */
const ROWS_SHOWN = 200;

/** A column's header as a chemist reads it: the label, and the unit when one was stated. */
export const headerOf = (column: TableColumn): string =>
  column.unit ? `${column.label} (${column.unit})` : column.label;

/** A cell as text. A number through `formatScientificNumber`, never the browser's locale. */
const shown = (value: TableCell | undefined): string =>
  value === null || value === undefined
    ? '—'
    : typeof value === 'number'
      ? formatScientificNumber(value)
      : value;

/**
 * What a typed cell becomes: empty is `null`; a number if the column held a number (or nothing) and
 * the text parses; otherwise text. A text cell is never coerced (sample id `007` is not seven).
 */
export function parseCell(text: string, previous: TableCell | undefined): TableCell {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (typeof previous !== 'string') {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return text;
}

interface CellEdit {
  row: number;
  key: string;
  text: string;
  /** The revision this cell edit was started on — what the save names as its parent. */
  base: number;
}

type Sort = { key: string; direction: 'ascending' | 'descending' } | null;

function compare(a: TableCell | undefined, b: TableCell | undefined): number {
  // Absent values last whichever way the column is sorted — an empty cell is not "smallest".
  const aMissing = a === null || a === undefined;
  const bMissing = b === null || b === undefined;
  if (aMissing || bMissing) return aMissing === bMissing ? 0 : aMissing ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

export function TableView({
  sessionId,
  view,
  spec,
  isHead,
}: {
  sessionId: string;
  view: ExhibitView;
  spec: TableSpec;
  isHead: boolean;
}): React.JSX.Element {
  const [sort, setSort] = useState<Sort>(null);
  const [all, setAll] = useState(false);
  const [editing, setEditingState] = useState<CellEdit | null>(null);
  // A cell save the service refused: the value is kept for Retry.
  const [unsaved, setUnsaved] = useState<{ edit: CellEdit; next: TableCell } | null>(null);
  // Mirrored in a ref: a cell commits on Enter and on blur, and the second commit must find
  // nothing, or one keystroke writes two revisions.
  const pending = useRef<typeof editing>(null);
  const setEditing = (next: typeof editing): void => {
    pending.current = next;
    setEditingState(next);
  };
  const revise = useRevise(sessionId, view);
  // The stored spec every write starts from; `null` only when the service sent none it could read.
  const raw = rawOf(view, 'table');
  // A table bound whole: every cell is the tool's, and the one marker is above the table.
  const rowsFrom = provenanceAt(view, { at: 'rows_from' });

  // Row indexes into the spec, in drawn order. Indexes rather than rows, so an edit addresses the
  // spec's row whatever order it is drawn in.
  const order = useMemo(() => {
    const indexes = spec.rows.map((_, i) => i);
    if (!sort) return indexes;
    const sign = sort.direction === 'ascending' ? 1 : -1;
    return indexes.sort((i, j) => {
      const c = compare(spec.rows[i]?.[sort.key], spec.rows[j]?.[sort.key]);
      // Missing values stay last in both directions; only real comparisons are flipped.
      const missing = spec.rows[i]?.[sort.key] == null || spec.rows[j]?.[sort.key] == null;
      return missing ? c : c * sign;
    });
  }, [spec.rows, sort]);

  if (revise.state.status === 'stale') {
    const stale = revise.state;
    return (
      <RebasePrompt
        sessionId={sessionId}
        exhibitId={view.exhibit_id}
        base={stale.base}
        head={stale.head}
        mode={stale.options.replay ? 'apply' : 'replace'}
        saving={stale.retrying}
        problem={stale.problem}
        onRetry={() => void revise.retryOnHead()}
        onDiscard={revise.discard}
      />
    );
  }

  const toggleSort = (key: string): void =>
    setSort((current) =>
      current?.key !== key
        ? { key, direction: 'ascending' }
        : current.direction === 'ascending'
          ? { key, direction: 'descending' }
          : null,
    );

  /** Save one cell: built from the stored rows, and replayable onto a newer head on a 409. */
  const saveCell = async (edit: CellEdit, next: TableCell): Promise<void> => {
    if (!raw?.rows) return;
    const column = spec.columns.find((c) => c.key === edit.key);
    const withCell = (rows: NonNullable<typeof raw.rows>): typeof rows =>
      rows.map((row, i) => (i === edit.row ? { ...row, [edit.key]: next } : row));
    setUnsaved(null);
    const ok = await revise.save(
      // From the stored rows, so every binding in every other cell is sent back as it was stored.
      { ...raw, rows: withCell(raw.rows) },
      `Edited ${column ? headerOf(column) : edit.key} in row ${edit.row + 1}`,
      edit.base,
      {
        // The same cell on the head, if it is still a plain cell there.
        replay: (head) => {
          const headRaw = rawOf(head, 'table');
          const cell = headRaw?.rows?.[edit.row];
          if (!headRaw?.rows || headRaw.rows_from || !cell) return null;
          if (!headRaw.columns.some((c) => c.key === edit.key) || isBound(cell[edit.key])) {
            return null;
          }
          return { ...headRaw, rows: withCell(headRaw.rows) };
        },
      },
    );
    // A refusal keeps what was typed, so it can be sent again rather than typed again.
    if (!ok) setUnsaved({ edit, next });
  };

  const commit = async (): Promise<void> => {
    const edit = pending.current;
    if (!edit) return;
    const previous = spec.rows[edit.row]?.[edit.key];
    const next = parseCell(edit.text, previous);
    setEditing(null);
    if (next === (previous ?? null)) return;
    await saveCell(edit, next);
  };

  /**
   * The detach for one bound position, or undefined where it cannot be offered. Built per render,
   * so the base is the revision drawn.
   */
  const detachFor = (target: BoundTarget, provenance: Provenance): (() => void) | undefined => {
    if (!isHead || !raw || !canDetach(target, provenance)) return undefined;
    const base = view.revision;
    return () => {
      const next = detach(raw, spec, target);
      if (next) {
        void revise.save(next, `Detached ${pathOf(target)} from its tool result`, base, {
          replay: detachReplay(target),
        });
      }
    };
  };

  const drawn = all ? order : order.slice(0, ROWS_SHOWN);
  // Aligned by column, not by cell: a column of figures reads down its decimal points, and an empty
  // cell in it is a dash in the figures' place rather than one hanging at the other edge.
  const numericColumns = new Set(
    spec.columns
      .filter((c) => spec.rows.some((row) => typeof row[c.key] === 'number'))
      .map((c) => c.key),
  );
  const headers = spec.columns.map(headerOf);
  // The CSV is keyed by the header the reader sees, so the file and the screen agree on what a
  // column is called and which unit it is in; `toCsv` carries the formula-injection guard.
  const records = spec.rows.map((row) =>
    Object.fromEntries(spec.columns.map((c) => [headerOf(c), row[c.key] ?? null])),
  );

  return (
    <div className="flex flex-col gap-2">
      {rowsFrom && (
        <p className="flex flex-wrap items-center gap-1.5 text-2xs text-ink-muted">
          <ProvenanceMarker
            provenance={rowsFrom}
            onDetach={detachFor({ at: 'rows_from' }, rowsFrom)}
            detachDisabled={revise.state.status === 'saving'}
          />
          Every row is taken from {rowsFrom.tool || 'a tool result'} at{' '}
          <span className="font-mono">{rowsFrom.pointer || '/'}</span>
          {rowsFrom.ok === false ? ` — ${SOURCE_GONE}.` : '.'} Read-only until detached.
        </p>
      )}
      <div
        tabIndex={0}
        role="region"
        aria-label={`${view.title} — table`}
        className="overflow-x-auto rounded-lg border border-border-subtle focus-ring"
      >
        <table className="w-full text-left text-xs">
          <thead className="bg-surface-sunken text-2xs text-ink-subtle">
            <tr>
              {spec.columns.map((column) => {
                const sorted = sort?.key === column.key ? sort.direction : undefined;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={sorted ?? 'none'}
                    className={cn(
                      'px-2.5 py-1.5 font-medium whitespace-nowrap',
                      numericColumns.has(column.key) && 'text-right',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      className="inline-flex items-center gap-1 rounded-sm hover:text-ink focus-ring"
                    >
                      {column.label}
                      {column.unit && <span className="text-ink-subtle"> ({column.unit})</span>}
                      {sorted === 'ascending' && <ArrowUp aria-hidden className="size-3" />}
                      {sorted === 'descending' && <ArrowDown aria-hidden className="size-3" />}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {drawn.map((rowIndex) => {
              const row = spec.rows[rowIndex] ?? {};
              return (
                <tr key={rowIndex}>
                  {spec.columns.map((column) => {
                    const value = row[column.key];
                    const numeric = numericColumns.has(column.key);
                    const isEditing = editing?.row === rowIndex && editing.key === column.key;
                    const target: BoundTarget = { at: 'cell', row: rowIndex, key: column.key };
                    const bound = rowsFrom ? null : provenanceAt(view, target);
                    return (
                      <td
                        key={column.key}
                        className={
                          numeric ? 'px-2.5 py-1 text-right font-mono tabular-nums' : 'px-2.5 py-1'
                        }
                      >
                        {bound ? (
                          <span className="inline-flex items-center gap-1">
                            {bound.ok === false ? (
                              <span className="text-2xs text-warn-ink">{SOURCE_GONE}</span>
                            ) : (
                              shown(value)
                            )}
                            <ProvenanceMarker
                              provenance={bound}
                              onDetach={detachFor(target, bound)}
                              detachDisabled={revise.state.status === 'saving'}
                            />
                          </span>
                        ) : isEditing ? (
                          <input
                            // The reader just asked to type in this cell.
                            // eslint-disable-next-line jsx-a11y/no-autofocus
                            autoFocus
                            aria-label={`${headerOf(column)}, row ${rowIndex + 1}`}
                            value={editing.text}
                            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void commit();
                              if (e.key === 'Escape') setEditing(null);
                            }}
                            onBlur={() => void commit()}
                            className="w-full min-w-16 rounded-sm border border-brand bg-surface-raised px-1 font-mono text-xs focus-ring"
                          />
                        ) : isHead && !rowsFrom && raw ? (
                          <button
                            type="button"
                            aria-label={`Edit ${headerOf(column)}, row ${rowIndex + 1}: ${shown(value)}`}
                            onClick={() =>
                              setEditing({
                                base: view.revision,
                                row: rowIndex,
                                key: column.key,
                                text: value === null || value === undefined ? '' : String(value),
                              })
                            }
                            disabled={revise.state.status === 'saving'}
                            className="w-full rounded-sm text-inherit hover:bg-surface-sunken focus-ring"
                            style={{ textAlign: 'inherit' }}
                          >
                            {shown(value)}
                          </button>
                        ) : (
                          shown(value)
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {revise.state.status === 'saving' && (
        <p role="status" className="text-2xs text-ink-muted">
          Saving your edit as a new revision…
        </p>
      )}
      {revise.state.status === 'failed' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-xs text-danger-ink">
            {revise.state.message}
            {unsaved &&
              ` Your value “${unsaved.edit.text}” in row ${unsaved.edit.row + 1} was not saved.`}
          </p>
          {unsaved && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => void saveCell(unsaved.edit, unsaved.next)}
            >
              Retry
            </Button>
          )}
        </div>
      )}

      <div data-print="hide" className="flex flex-wrap items-center gap-2">
        {order.length > drawn.length && (
          <Button variant="outline" size="xs" onClick={() => setAll(true)}>
            Show all {order.length} rows
          </Button>
        )}
        <DownloadCsv headers={headers} records={records} name={view.title || view.exhibit_id} />
        {isHead && raw && !rowsFrom && (
          <span className="text-2xs text-ink-subtle">
            Select a cell to correct it
            {view.bindings.length > 0 || raw.rows?.some((r) => Object.values(r).some(isBound))
              ? '; a linked value is read-only until detached.'
              : '.'}
          </span>
        )}
      </div>
    </div>
  );
}
