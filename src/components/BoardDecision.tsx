/**
 * "Review and decide" on a row that waits for a plan decision (the activity board and the
 * overview). It does not decide anything itself: it opens the conversation's own plan card in a
 * dialog, so every rule that card carries holds here too: the steps and the tools approving would
 * authorise are shown in full, the decision binds to the plan revision shown (a 409 re-reads and
 * asks again), both choices are confirmed, only the plan's author (or the owner) can decide, and
 * the service records it against the account.
 *
 * Plans only. A question is answered by sending a message, which belongs in its conversation.
 *
 * The dialog belongs to the screen, not to the row: once a decision is recorded the row stops
 * asking and leaves its list, and a dialog inside it would vanish before the person saw the result.
 */

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { PlanApprovalPrompt } from './ApprovalPrompt.tsx';
import type { BoardItem } from '../state/activityBoard.ts';

/** The row's button, for an item that waits on a plan; nothing for any other. */
export function BoardDecision({
  item,
  onOpen,
  size = 'sm',
}: {
  item: BoardItem;
  onOpen: (item: BoardItem) => void;
  size?: 'xs' | 'sm';
}): React.JSX.Element | null {
  if (!item.plan) return null;
  return (
    <Button variant="outline" size={size} onClick={() => onOpen(item)}>
      <ShieldCheck aria-hidden />
      Review and decide
    </Button>
  );
}

/**
 * The screen's one decision dialog. `open(item)` shows that item's plan; the item is kept as it
 * was when opened, so the card survives the row changing under it.
 */
export function useBoardDecision(): {
  open: (item: BoardItem) => void;
  dialog: React.JSX.Element;
} {
  const [shown, setShown] = useState<BoardItem | null>(null);
  const navigate = useNavigate();
  const plan = shown?.plan ?? null;
  const dialog = (
    <Dialog open={shown !== null} onOpenChange={(open) => !open && setShown(null)}>
      {shown && plan && (
        <DialogContent
          title={`Plan for “${shown.title}”`}
          description="Read the plan and what approving it authorises, then approve or decline. The decision is recorded against your account."
          titleVisible
        >
          <div className="min-h-0 overflow-y-auto p-4">
            <PlanApprovalPrompt
              sessionId={plan.sessionId}
              planTodos={plan.todos}
              planHash={plan.hash}
              planScope={plan.scope}
              {...(plan.author !== undefined ? { planAuthor: plan.author } : {})}
              openConversation={() => {
                const id = shown.id;
                setShown(null);
                void navigate(`/c/${id}`);
              }}
            />
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
  return { open: setShown, dialog };
}
