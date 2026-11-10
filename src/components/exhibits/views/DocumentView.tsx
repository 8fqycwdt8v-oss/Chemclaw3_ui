/**
 * A document artefact: a report draft, an SOP section, a comparison write-up.
 *
 * Read through the app's own `Markdown`, which forbids raw HTML, `script`, `iframe`, `object` and
 * `form` — the reason the declined interactive kind is not needed for a draft, and the reason a
 * tool result that carried prompt-injection markup into the agent's prose cannot carry it into the
 * page. Citations are the same chips an answer has.
 *
 * Edited as text with a preview beside it, saved as a revision on top of the one the edit started
 * on. The edit is only offered on the **head**: editing revision 2 of a document whose head is 4
 * would be either a revert nobody asked for or a guaranteed 409. The edit itself lives in
 * `exhibitEdits`, so a tab switch, another pick or a closed pane does not lose it.
 */

import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { useAuth } from '../../../auth/AuthContext.tsx';
import { api } from '../../../api/client.ts';
import type { DocumentSpec, ExhibitView } from '../../../../shared/exhibits.ts';
import {
  documentEditOf,
  isUnsaved,
  setDocumentEdit,
  useExhibitEdits,
  type DocumentEdit,
} from '../../../state/exhibitEdits.ts';
import { Markdown } from '../../LazyMarkdown.tsx';
import { Button } from '@/components/ui/button';
import { RebasePrompt } from '../RebasePrompt.tsx';
import { useRevise } from '../useRevise.ts';

export function DocumentView({
  sessionId,
  view,
  spec,
  isHead,
}: {
  sessionId: string;
  view: ExhibitView;
  spec: DocumentSpec;
  isHead: boolean;
}): React.JSX.Element {
  /*
   * `draft.base` is recorded when Edit is pressed and is what the save names as its parent — never
   * the revision on screen when Save is pressed. The head refetches under an open editor, and a
   * save that took `view.revision` then would be accepted as the child of a revision the chemist
   * never read, discarding it with no 409.
   */
  const { auth } = useAuth();
  const draft = useExhibitEdits((s) => documentEditOf(s, sessionId, view.exhibit_id));
  const setDraft = (next: DocumentEdit | null): void =>
    setDocumentEdit(sessionId, view.exhibit_id, next);
  const [rebaseProblem, setRebaseProblem] = useState<string | null>(null);
  const revise = useRevise(sessionId, view);
  const saving = revise.state.status === 'saving';

  if (revise.state.status === 'stale') {
    const stale = revise.state;
    /** Keep the chemist's text, now measured against the head: they merge by hand, seeing the diff. */
    const keepEditing = async (): Promise<void> => {
      if (!draft) return;
      try {
        const head = await api.getExhibit(sessionId, view.exhibit_id, auth);
        const from = head.spec?.kind === 'document' ? head.spec.markdown : '';
        setDraft({ ...draft, base: head.revision, from });
        setRebaseProblem(null);
        revise.reset();
      } catch (err) {
        setRebaseProblem(
          err instanceof Error ? err.message : 'The latest revision could not be read.',
        );
      }
    };
    return (
      <RebasePrompt
        sessionId={sessionId}
        exhibitId={view.exhibit_id}
        base={stale.base}
        head={stale.head}
        mode="replace"
        saving={stale.retrying}
        problem={rebaseProblem ?? stale.problem}
        onRetry={() => void revise.retryOnHead().then((ok) => ok && setDraft(null))}
        onKeepEditing={draft ? () => void keepEditing() : undefined}
        onDiscard={() => {
          revise.discard();
          setDraft(null);
        }}
      />
    );
  }

  if (draft === null || !isHead) {
    return (
      <div className="flex flex-col gap-3">
        {isHead && (
          <div data-print="hide" className="flex justify-end">
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                revise.reset();
                setDraft({
                  text: spec.markdown,
                  base: view.revision,
                  from: spec.markdown,
                  note: '',
                });
              }}
            >
              <Pencil aria-hidden className="size-3.5" />
              Edit
            </Button>
          </div>
        )}
        {!isHead && isUnsaved(draft) && (
          <p role="note" data-print="hide" className="text-2xs text-ink-muted">
            You have an unsaved edit on the latest revision; pick it in the revision list to go on.
          </p>
        )}
        <div className="text-sm">
          <Markdown>{spec.markdown}</Markdown>
        </div>
      </div>
    );
  }

  const save = async (): Promise<void> => {
    const ok = await revise.save(
      { kind: 'document', markdown: draft.text },
      draft.note.trim(),
      draft.base,
    );
    if (ok) setDraft(null);
  };

  return (
    <div className="flex flex-col gap-3">
      {draft.base !== view.revision && (
        <p role="note" className="text-2xs text-ink-muted">
          Your edit was started on revision {draft.base}; the latest is revision {view.revision}.
          Saving shows you what changed in between before anything is replaced.
        </p>
      )}
      {/* Side by side only when the pane itself is wide, not the window. */}
      <div className="grid gap-3 @2xl:grid-cols-2">
        <label className="flex flex-col gap-1 text-2xs text-ink-subtle">
          Document text (Markdown)
          <textarea
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            rows={16}
            className="min-h-48 rounded-md border border-border-subtle bg-surface-raised p-2 font-mono text-xs text-ink focus-ring"
          />
        </label>
        <section
          aria-label="Preview"
          className="rounded-md border border-border-subtle p-2 text-sm"
        >
          <p className="mb-1 text-2xs text-ink-subtle">Preview</p>
          <Markdown>{draft.text}</Markdown>
        </section>
      </div>
      <label className="flex flex-col gap-1 text-2xs text-ink-subtle">
        What you changed, for the revision history
        <input
          value={draft.note}
          onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          className="rounded-md border border-border-subtle bg-surface-raised px-2 py-1 text-sm text-ink focus-ring"
        />
      </label>
      {revise.state.status === 'failed' && (
        <p role="alert" className="text-xs text-danger-ink">
          {revise.state.message} Your text is kept; you can save again.
        </p>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={() => void save()}
          disabled={saving || draft.text === draft.from}
        >
          {saving ? 'Saving…' : `Save as revision ${draft.base + 1}`}
        </Button>
        <Button variant="outline" size="sm" onClick={() => setDraft(null)} disabled={saving}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
