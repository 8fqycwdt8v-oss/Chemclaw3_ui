/**
 * Delete one artefact, after being asked.
 *
 * The artefact and every revision of it go, for everybody in the conversation, and there is no way
 * back, so the action is confirmed first (`AlertDialog`: focus on Cancel, no click-outside). The
 * service allows it to the conversation's owner and to the artefact's creator only; the menu offers
 * it to nobody else (`canDeleteExhibit`), and a refusal that still arrives is said as it is.
 */

import { useAuth } from '../../auth/AuthContext.tsx';
import { api } from '../../api/client.ts';
import { ApiError } from '../../api/errors.ts';
import { announceStatus } from '../../state/announce.ts';
import { exhibitDeleted } from '../../state/exhibitDeleted.ts';
import type { ExhibitView } from '../../../shared/exhibits.ts';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { UNTITLED } from './kind.tsx';

/**
 * Whether to offer Delete: the conversation's owner (a conversation with no `membership` is the
 * reader's own) or the artefact's creator. The service decides; this only keeps the menu honest.
 */
export function canDeleteExhibit(
  view: Pick<ExhibitView, 'created_by'>,
  viewer: string | null,
  isMember: boolean,
): boolean {
  return !isMember || (viewer !== null && view.created_by === viewer);
}

export function DeleteExhibit({
  sessionId,
  view,
  revisionCount,
  open,
  onOpenChange,
  onProblem,
}: {
  sessionId: string;
  view: ExhibitView;
  /** How many revisions go with it. */
  revisionCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProblem: (message: string | null) => void;
}): React.JSX.Element {
  const { auth } = useAuth();
  const title = view.title || UNTITLED;

  const remove = async (): Promise<void> => {
    onProblem(null);
    try {
      await api.deleteExhibit(sessionId, view.exhibit_id, auth);
    } catch (err) {
      // Already gone (another tab, the owner): that is what was asked for.
      if (!(err instanceof ApiError && err.status === 404)) {
        onProblem(err instanceof Error && err.message ? err.message : 'The delete failed.');
        return;
      }
    }
    exhibitDeleted(sessionId, view.exhibit_id);
    announceStatus(`Deleted ${title}.`);
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete “{title}”?</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>
              The artefact and{' '}
              {revisionCount === 1 ? 'its one revision' : `all ${revisionCount} of its revisions`}{' '}
              are removed for everybody in this conversation. This cannot be undone.
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => void remove()}>
            Delete artefact
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
