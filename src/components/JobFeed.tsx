/**
 * Durable jobs that finished outside a turn, pushed back over `GET /sessions/{id}/events`.
 *
 * Not scoped to the open conversation: completions usually land elsewhere, so cards name their
 * conversation and link back (`useJobStreams` watches several sessions). A separate band rather
 * than chat messages, since these are not part of the persisted transcript. Dismissal sets a flag
 * rather than deleting: the feed persists and this is the only copy.
 *
 * It does not crowd the conversation: one unseen result opens as a card, anything else (several, or
 * results already seen) sits behind a one-line "3 finished · Show". The person's own choice holds
 * until everything has been seen, when it folds again. Nothing here is a live region.
 */

import { useShallow } from 'zustand/react/shallow';
import { useEffect, useId, useRef, useState } from 'react';
import { Undo2, X } from 'lucide-react';
import { useNavigate } from 'react-router';
import { outcomeOf } from '../../shared/events.ts';
import { useChatStore } from '../state/chatStore.ts';
import { endingOf } from '../state/conversationStatus.ts';
import { relativeTime } from '../lib/format.ts';
import { cn } from '../lib/cn.ts';
import { JobFailureCard, JobResultCard } from './JobResultCard.tsx';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * One title per conversation, all a card needs. A narrow selector: the whole conversation map
 * changes on every token flush, titles change once. Exported so `tests/renderStorm.test.tsx` can
 * pin that.
 */
export const jobFeedTitles = (s: {
  conversations: Record<string, { title: string }>;
}): Record<string, string> =>
  Object.fromEntries(Object.entries(s.conversations).map(([id, c]) => [id, c.title]));

export function JobFeed(): React.JSX.Element | null {
  const jobFeed = useChatStore((s) => s.jobFeed);
  const activeId = useChatStore((s) => s.activeId);
  const titles = useChatStore(useShallow(jobFeedTitles));
  const dismiss = useChatStore((s) => s.dismissJobItem);
  const restore = useChatStore((s) => s.restoreJobItem);
  /** What the last dismissal took, so one press brings all of it back. */
  const [undoable, setUndoable] = useState<{ jobId: string; sessionId: string }[]>([]);
  /** The person's own choice to show or fold the cards; `null` leaves it to what is unseen. */
  const [shown, setShown] = useState<boolean | null>(null);
  const listId = useId();
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigate = useNavigate();

  useEffect(() => () => void (undoTimer.current && clearTimeout(undoTimer.current)), []);

  const visible = jobFeed.filter((j) => !j.dismissed).sort((a, b) => b.receivedAt - a.receivedAt);
  const unseen = visible.filter((j) => !j.seen).length;
  // Folded again once everything has been seen, whatever was chosen before.
  const [lastUnseen, setLastUnseen] = useState(unseen);
  if (unseen !== lastUnseen) {
    setLastUnseen(unseen);
    if (unseen === 0) setShown(null);
  }
  const open = shown ?? (visible.length === 1 && unseen === 1);

  const onDismiss = (items: { jobId: string; sessionId: string }[]): void => {
    for (const item of items) dismiss(item.jobId, item.sessionId);
    setUndoable(items);
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndoable([]), 8000);
  };

  if (visible.length === 0 && undoable.length === 0) return null;

  return (
    <section
      aria-label="Finished background jobs"
      // Not a live region: the announcer says an ending once, and a region that re-read whole
      // cards on every change would say it again.
      aria-live="off"
      className="border-t border-border-subtle bg-surface-sunken px-4 py-3"
    >
      <div className="mx-auto w-full max-w-prose">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-2xs font-medium tracking-wide text-ink-subtle uppercase">
            Finished in the background
          </h2>
          <div className="flex items-center gap-1">
            {undoable.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  for (const item of undoable) restore(item.jobId, item.sessionId);
                  setUndoable([]);
                }}
              >
                <Undo2 />
                Undo dismiss
              </Button>
            )}
            {visible.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                aria-expanded={open}
                aria-controls={listId}
                onClick={() => setShown(!open)}
              >
                {`${visible.length} finished · ${open ? 'Hide' : 'Show'}`}
              </Button>
            )}
            {visible.length > 1 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() =>
                  onDismiss(visible.map((j) => ({ jobId: j.event.job_id, sessionId: j.sessionId })))
                }
              >
                Clear all
              </Button>
            )}
          </div>
        </div>

        {open && visible.length > 0 && (
          <ul id={listId} className="flex flex-wrap gap-2">
            {visible.map((item) => {
              const elsewhere = item.conversationId && item.conversationId !== activeId;
              const title = item.conversationId ? titles[item.conversationId] : undefined;
              return (
                <li
                  key={`${item.event.job_id}:${item.sessionId}`}
                  className={cn(
                    'relative rounded-lg border p-3 pr-8 shadow-xs',
                    // Tinted at the card level, not just in the text: a failure and a success in
                    // the same row of cards have to be distinguishable before either is read.
                    endingOf(item) === 'failed'
                      ? 'border-danger/40 bg-danger-soft'
                      : 'border-border-subtle bg-surface-raised',
                  )}
                >
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={() =>
                          onDismiss([{ jobId: item.event.job_id, sessionId: item.sessionId }])
                        }
                        aria-label={`Dismiss job ${item.event.job_id}`}
                        className="tap-target absolute top-1.5 right-1.5"
                      >
                        <X />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Dismiss — you can undo for a few seconds</TooltipContent>
                  </Tooltip>

                  {item.event.type === 'job_failed' ? (
                    <JobFailureCard
                      jobId={item.event.job_id}
                      reason={item.event.reason}
                      outcome={outcomeOf(item.event)}
                    />
                  ) : (
                    <JobResultCard
                      jobId={item.event.job_id}
                      summary={item.event.summary}
                      sessionId={item.sessionId}
                      conversationId={item.conversationId}
                    />
                  )}

                  <p
                    className={cn(
                      'mt-2 flex flex-wrap items-center gap-x-2 text-2xs',
                      // On the tinted card the quiet grey falls short of 4.5:1 in the dark theme.
                      endingOf(item) === 'failed' ? 'text-danger-ink' : 'text-ink-subtle',
                    )}
                  >
                    {/* "Seen", not "finished": the backend sends no completion time, and a job may
                        have completed long before the stream delivered it. */}
                    <span>seen {relativeTime(item.receivedAt)}</span>
                    {elsewhere && title && (
                      <Button
                        variant="link"
                        size="xs"
                        className="tap-target h-auto p-0 text-2xs"
                        onClick={() => void navigate(`/c/${item.conversationId}`)}
                      >
                        from “{title}”
                      </Button>
                    )}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
