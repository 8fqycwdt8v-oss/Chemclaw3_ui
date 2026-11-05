/**
 * "This artefact moved while you were editing it" — and what moved, before anything is saved.
 *
 * The shape `ProtocolEditor` uses for its own 409, with the one addition the artefact contract
 * makes possible: the service names the head it moved to, so the comparison can be drawn at once
 * — **your base against that head**, which is exactly what somebody else changed. Nothing is
 * chosen for the chemist: a silent rebase would be the overwrite the 409 refused, one step later.
 *
 * The buttons say what they do. `apply` re-applies one change (a cell, a detach, a title) to the
 * head, keeping everything else in it. `replace` stores the chemist's whole version over the head,
 * undoing what the diff shows, so it says "replace"; where the view can, it also offers to keep
 * editing against the head, which is how two edits of one document are merged by hand.
 *
 * `RevisionDiff` renders the service's `ExhibitDiff`, which is `DesignDiff`'s shape on purpose.
 */

import { useAuth } from '../../auth/AuthContext.tsx';
import { useApiQuery } from '../../api/queryClient.ts';
import { exhibitDiffQuery } from '../../api/queries.ts';
import { RevisionDiff } from '../RevisionDiff.tsx';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/chem/Feedback';

export function RebasePrompt({
  sessionId,
  exhibitId,
  base,
  head,
  mode,
  saving,
  problem = null,
  onRetry,
  onKeepEditing,
  onDiscard,
}: {
  sessionId: string;
  exhibitId: string;
  base: number;
  head: number | null;
  /** `apply`: the edit is re-applied to the head. `replace`: the edit replaces the head whole. */
  mode: 'apply' | 'replace';
  saving: boolean;
  /** Why the last attempt did not land; the edit is still held. */
  problem?: string | null;
  onRetry: () => void;
  /** Keep editing, now against the head (documents). */
  onKeepEditing?: () => void;
  onDiscard: () => void;
}): React.JSX.Element {
  const { auth } = useAuth();
  const { data: diff, error } = useApiQuery({
    ...exhibitDiffQuery(sessionId, exhibitId, base, head ?? 0, auth),
    enabled: head !== null && head > base,
  });
  const target = head === null ? 'the latest revision' : `revision ${head}`;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-warn/40 bg-warn-soft p-3 text-sm">
      {/* The sentence alone is announced; the diff is there to be read, not read out. */}
      <p role="alert" className="text-warn-ink">
        {head === null
          ? `This artefact was revised after you opened revision ${base}. Your edit has not been saved.`
          : `This artefact was revised to revision ${head} after you opened revision ${base}. Your edit has not been saved — here is what changed in between.`}
      </p>
      {head !== null && head > base && !diff && !error && (
        <Loading size="xs">
          Comparing revision {base} with revision {head}…
        </Loading>
      )}
      {error && (
        <p className="text-xs text-ink-muted">The comparison could not be read: {error.message}</p>
      )}
      {diff && (
        <div className="rounded-md bg-surface-raised p-2">
          <RevisionDiff diff={diff} />
        </div>
      )}
      <p className="text-xs text-ink-muted">
        {mode === 'apply'
          ? `Applying puts your one change into ${target} and keeps everything else in it.`
          : `Replacing stores your whole version as the new revision, which undoes the changes made in ${target}.`}
      </p>
      {problem && (
        <p role="alert" className="text-xs text-danger-ink">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={mode === 'replace' && onKeepEditing ? 'outline' : 'default'}
          onClick={onRetry}
          disabled={saving}
        >
          {saving
            ? 'Saving…'
            : mode === 'apply'
              ? `Apply my change to ${target}`
              : `Replace ${target} with my version`}
        </Button>
        {onKeepEditing && (
          <Button size="sm" onClick={onKeepEditing} disabled={saving}>
            Keep editing against {target}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={onDiscard} disabled={saving}>
          Discard my edit
        </Button>
      </div>
    </div>
  );
}
