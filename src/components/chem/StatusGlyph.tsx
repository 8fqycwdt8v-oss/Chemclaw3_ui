/**
 * One conversation's state as a small mark: the same language in the sidebar, the quick switcher
 * and the activity board.
 *
 * Colour never carries it alone: every state has its own shape (ring, dashed ring, flask,
 * diamond, dot, triangle, pause) and a visually hidden sentence for assistive tech. Motion is
 * limited to the two states that are happening now, and the global reduced-motion rule in
 * `index.css` freezes both without a second opt-out here.
 */

import { CirclePause, FlaskConical, TriangleAlert } from 'lucide-react';
import type { ConversationState } from '../../state/conversationStatus.ts';
import { cn } from '@/lib/utils';

/** What assistive tech hears for the state; the live line under the title says the rest. */
export const STATE_LABEL: Record<ConversationState, string> = {
  needs_you: 'Needs you.',
  failed: 'Failed.',
  answering: 'Answering.',
  in_line: 'Waiting in line.',
  calculating: 'Calculation running.',
  unread: 'New result.',
  stopped: 'Stopped.',
  interrupted: 'Interrupted.',
  idle: '',
};

function Shape({
  state,
  count,
}: {
  state: ConversationState;
  count: number;
}): React.JSX.Element | null {
  switch (state) {
    case 'answering':
      return (
        <svg viewBox="0 0 16 16" className="size-4 animate-spin text-brand" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
          <path
            d="M8 2a6 6 0 0 1 6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );
    case 'in_line':
      return (
        <svg viewBox="0 0 16 16" className="size-4 text-ink-muted" fill="none">
          <circle
            cx="8"
            cy="8"
            r="5.5"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeDasharray="3 2.4"
          />
        </svg>
      );
    case 'calculating':
      return (
        <span className="relative inline-flex">
          <FlaskConical className="size-4 animate-[pulse_2.6s_ease-in-out_infinite] text-brand" />
          {count > 1 && (
            <span className="absolute -top-1.5 -right-1.5 rounded-full bg-brand px-1 text-[9px] leading-[13px] font-semibold text-brand-fg">
              {count}
            </span>
          )}
        </span>
      );
    case 'needs_you':
      return (
        <svg viewBox="0 0 16 16" className="size-4 text-warn" fill="currentColor">
          <path d="M8 1.5 14.5 8 8 14.5 1.5 8z" />
        </svg>
      );
    case 'unread':
      return <span className="size-2.5 rounded-full bg-brand" />;
    case 'stopped':
      return (
        <svg viewBox="0 0 16 16" className="size-4 text-ink-subtle" fill="none">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
          <rect x="5.5" y="5.5" width="5" height="5" rx="0.75" fill="currentColor" />
        </svg>
      );
    case 'failed':
      return <TriangleAlert className="size-4 text-danger" />;
    case 'interrupted':
      return <CirclePause className="size-4 text-ink-subtle" />;
    case 'idle':
      return null;
  }
}

export function StatusGlyph({
  state,
  runningJobs = 0,
  spoken = true,
  className,
}: {
  state: ConversationState;
  /** Open calculations; shown as a count on the flask when several. */
  runningJobs?: number;
  /**
   * Include the state's sentence for assistive tech. A row that names itself by its title turns
   * this off and puts `STATE_LABEL` after the title, so its accessible name still starts with it.
   */
  spoken?: boolean;
  className?: string;
}): React.JSX.Element {
  // The box is always there so titles line up whether or not a row has anything to show.
  return (
    <span
      className={cn('flex size-4 shrink-0 items-center justify-center', className)}
      data-state={state}
    >
      <span aria-hidden className="inline-flex">
        <Shape state={state} count={runningJobs} />
      </span>
      {spoken && STATE_LABEL[state] && <span className="sr-only-live">{STATE_LABEL[state]}</span>}
    </span>
  );
}
