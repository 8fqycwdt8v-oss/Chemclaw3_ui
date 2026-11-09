/**
 * Speaks for a queued decision whose card is no longer on screen (the popover closed, the person
 * moved on): "Approving plan in <title>, Undo" until it is sent, then the result. While a card
 * shows the action, the card speaks and this stays out of the way.
 */

import { useEffect, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';
import { openPath } from '../../lib/navigateRef.ts';
import {
  actionsSnapshot,
  cancelAction,
  clearAction,
  subscribeActions,
  viewersSnapshot,
  type QueuedAction,
} from '../../state/inlineQueue.ts';
import { useSecondsLeft } from './useInlineAction.ts';
import { ActionOutcome } from './ActionStatus.tsx';

const RESULT_MS = 8_000;

function TrayItem({ action }: { action: QueuedAction }): React.JSX.Element {
  const pending = action.phase === 'pending';
  const left = useSecondsLeft(pending ? action.deadline : null);
  useEffect(() => {
    if (pending || action.phase === 'sending') return;
    const id = setTimeout(() => clearAction(action.key), RESULT_MS);
    return () => clearTimeout(id);
  }, [pending, action.phase, action.key]);
  return (
    <li className="pointer-events-auto flex items-start gap-3 rounded-lg border border-border-subtle bg-surface-raised p-3 text-sm shadow-lg">
      <div className="min-w-0 flex-1">
        {pending ? (
          <p>
            <span className="font-medium">{action.doing}</span> in {action.title} — sending in{' '}
            {left} s
          </p>
        ) : (
          <ActionOutcome action={action} />
        )}
        <button
          type="button"
          className="focus-ring mt-1 mr-3 text-xs underline underline-offset-2"
          onClick={() => openPath(`/c/${action.conversationId}`)}
        >
          Open conversation
        </button>
        {pending && (
          <button
            type="button"
            className="focus-ring tap-target mt-1 rounded border border-border-strong px-2 py-0.5 text-xs font-medium"
            onClick={() => cancelAction(action.key)}
          >
            Undo
          </button>
        )}
      </div>
      {!pending && action.phase !== 'sending' && (
        <button
          type="button"
          aria-label="Dismiss"
          className="focus-ring tap-target rounded p-1"
          onClick={() => clearAction(action.key)}
        >
          <X aria-hidden className="size-4" />
        </button>
      )}
    </li>
  );
}

export function ActionTray(): React.JSX.Element | null {
  const all = useSyncExternalStore(subscribeActions, actionsSnapshot, actionsSnapshot);
  const viewers = useSyncExternalStore(subscribeActions, viewersSnapshot, viewersSnapshot);
  const orphans = all.filter((a) => !viewers.get(a.key));
  if (orphans.length === 0) return null;
  return (
    <section
      aria-label="Decisions being sent"
      className="pointer-events-none fixed bottom-4 left-4 z-[60] w-[min(22rem,calc(100vw-2rem))]"
    >
      <ul className="flex flex-col gap-2">
        {orphans.map((a) => (
          <TrayItem key={a.key} action={a} />
        ))}
      </ul>
    </section>
  );
}
