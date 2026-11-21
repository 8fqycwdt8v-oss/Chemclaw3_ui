/**
 * What a queued decision looks like in a card, in each phase: the undo countdown, "Sent", and the
 * refusals. Plain words for each outcome; the card decides what to offer next.
 */

import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { cancelAction, type QueuedAction } from '../../state/inlineQueue.ts';
import { useSecondsLeft } from './useInlineAction.ts';

/** The undo line. The Undo button is a real button in the tab order, announced with its state. */
export function UndoLine({ action }: { action: QueuedAction }): React.JSX.Element {
  const left = useSecondsLeft(action.deadline);
  const row = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  // Safari does not focus a button when it is clicked, so after a click on Undo the focus is on the
  // page, not in this line: a click is remembered instead of read back from `activeElement`.
  const undone = useRef(false);
  // The choice that started the window has just been replaced by this line, so focus would be on
  // the page; it goes to Undo, where Enter or Escape takes the choice back.
  useLayoutEffect(() => {
    const card = row.current?.closest('[data-inline-card]');
    const active = document.activeElement;
    if (active === document.body || (card && card.contains(active))) undo.current?.focus();
  }, []);
  // When this line goes away while focus is in it (undone, or the window ended), focus goes back
  // to the card's first choice, or to the card itself once there is none (sent).
  useLayoutEffect(() => {
    const el = row.current;
    const card = el?.closest<HTMLElement>('[data-inline-card]') ?? null;
    return () => {
      if (!undone.current && !el?.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        const first = card?.querySelector<HTMLElement>('[data-inline-first]:not(:disabled)');
        (first ?? card)?.focus();
      });
    };
  }, []);
  return (
    <div ref={row} className="flex flex-wrap items-center gap-2" data-inline-pending={action.key}>
      <p className="text-sm">
        <span className="font-medium">{action.chose}</span> — sending in {left} s
      </p>
      <Button
        ref={undo}
        variant="outline"
        size="sm"
        aria-label={`Undo: ${action.chose} in ${action.title} is not sent yet`}
        onClick={() => {
          undone.current = true;
          cancelAction(action.key);
        }}
      >
        Undo
      </Button>
    </div>
  );
}

/** The result after the window: sent, or why not. */
export function ActionOutcome({ action }: { action: QueuedAction }): React.JSX.Element {
  switch (action.phase) {
    case 'sending':
      return <p className="text-sm">Sending…</p>;
    case 'sent':
      return (
        <p className="text-sm">
          <span className="font-medium">Sent.</span> {action.chose} in {action.title}. This cannot
          be undone now.
        </p>
      );
    case 'decided':
      return <p className="text-sm font-medium">Already decided elsewhere.</p>;
    case 'forbidden':
      return (
        <p role="alert" className="text-sm text-danger-ink">
          You can’t decide this. {action.message}
        </p>
      );
    case 'changed':
      return <p className="text-sm text-warn-ink">{action.message}</p>;
    case 'failed':
      return (
        <p role="alert" className="text-sm text-danger-ink">
          Not sent. {action.message}
        </p>
      );
    default:
      return <p className="text-sm">{action.chose}</p>;
  }
}
