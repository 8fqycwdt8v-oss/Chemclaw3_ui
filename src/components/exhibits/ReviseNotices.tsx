/**
 * What a write from a view that is not an editor says while it saves — a detach, today.
 *
 * A structures panel and a chart have no editor; their one write is Detach. The same three states
 * every artefact edit has — saving, refused, and moved underneath — are drawn here once for both,
 * with the rebase prompt in `apply` mode: a detach is replayed onto the head (`detachReplay`).
 */

import { RebasePrompt } from './RebasePrompt.tsx';
import type { Revise } from './useRevise.ts';

export function ReviseNotices({
  sessionId,
  exhibitId,
  revise,
}: {
  sessionId: string;
  exhibitId: string;
  revise: Revise;
}): React.JSX.Element | null {
  const { state } = revise;
  if (state.status === 'stale') {
    return (
      <RebasePrompt
        sessionId={sessionId}
        exhibitId={exhibitId}
        base={state.base}
        head={state.head}
        mode={state.options.replay ? 'apply' : 'replace'}
        saving={state.retrying}
        problem={state.problem}
        onRetry={() => void revise.retryOnHead()}
        onDiscard={revise.discard}
      />
    );
  }
  if (state.status === 'saving') {
    return (
      <p role="status" className="text-2xs text-ink-muted">
        Saving your edit as a new revision…
      </p>
    );
  }
  if (state.status === 'failed') {
    return (
      <p role="alert" className="text-xs text-danger-ink">
        {state.message}
      </p>
    );
  }
  return null;
}
