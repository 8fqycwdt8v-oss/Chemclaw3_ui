/**
 * What an artefact's deletion clears. A chunk of its own, loaded the first time a delete happens
 * (`exhibitPushed`, or the confirmation in the pane): a delete is rare, and the first load is held
 * to a budget (`scripts/check-bundle.mjs`).
 */

import { keys, queryClient } from '../api/queryClient.ts';
import type { ExhibitHeader, ExhibitListOut } from '../../shared/exhibits.ts';
import { dropEdit } from './exhibitEdits.ts';
import { refreshExhibitReads } from './exhibitEvents.ts';
import { useExhibitPane } from './exhibitPane.ts';

/**
 * An artefact was removed, here or in another tab: forget what is held for it — the focus, the
 * chips naming it, an unsaved edit of it and every cached read — then refetch the lists. The pane
 * falls back to the first artefact left.
 */
export function exhibitDeleted(sessionId: string, exhibitId: string): void {
  // No longer in front of the session, and no conversation holds a chip for it: the pane falls
  // back to the first artefact the list still has.
  useExhibitPane.setState((s) => {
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
  void refreshExhibitReads(sessionId);
}
