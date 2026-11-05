/**
 * The sentence under a conversation's title: what it is doing, counted up where that helps. One
 * wording for the sidebar, the quick switcher and the activity board.
 */

import { formatElapsed, relativeTime } from '../lib/format.ts';
import { useNow } from '../lib/ticker.ts';
import type { ConversationStatus } from '../state/conversationStatus.ts';

/** States whose line carries a clock that moves every second. */
const COUNTING = new Set(['answering', 'in_line', 'calculating']);

/** The part of the line that is a duration or a time, for `now`; empty when it has none. */
export function liveSuffix(status: ConversationStatus, now: number): string {
  if (status.since === null) return '';
  if (status.state === 'calculating') return `longest ${formatElapsed(now - status.since)}`;
  if (COUNTING.has(status.state)) return formatElapsed(now - status.since);
  return relativeTime(status.since);
}

/** The whole line as text, for the places that do not tick (a notification body, a test). */
export function describeLive(status: ConversationStatus, now: number): string {
  const suffix = liveSuffix(status, now);
  return [status.line, suffix].filter(Boolean).join(' · ');
}

function Ticking({ status }: { status: ConversationStatus }): React.JSX.Element {
  // Only a running row subscribes to the shared clock; an idle row never re-renders for it.
  const now = useNow();
  return <span aria-hidden>{` · ${liveSuffix(status, now)}`}</span>;
}

export function LiveLine({
  status,
  fallback,
  className,
}: {
  status: ConversationStatus;
  /** Shown when the state has nothing to say, e.g. when it was last used. */
  fallback: string;
  className?: string;
}): React.JSX.Element {
  if (!status.line) return <span className={className}>{fallback}</span>;
  const counting = COUNTING.has(status.state) && status.since !== null;
  // Several calculations beside a higher state still show: the glyph can only name one.
  const aside =
    (status.state === 'answering' || status.state === 'in_line') && status.runningJobs > 0
      ? ` · ${status.runningJobs} ${status.runningJobs === 1 ? 'calculation' : 'calculations'}`
      : '';
  return (
    <span className={className}>
      {status.line}
      {aside}
      {counting ? (
        <Ticking status={status} />
      ) : (
        status.since !== null && <span aria-hidden>{` · ${liveSuffix(status, 0)}`}</span>
      )}
    </span>
  );
}
