/**
 * In-app notices for work that finished in another conversation: a short stack (three at most) in
 * a corner, each with an "Open" action. They hide on their own after a while, and stop hiding
 * while the pointer is over them or focus is inside, so nothing is gone before it can be read or
 * reached by keyboard. Below the dialogs and drawers (a modal covers them, so the switcher is never
 * half hidden). Not a live region of its own: the one announcer already says it
 * (`notifyEvents.deliver`), and a second would say it twice. Loaded when the first appears.
 */

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { openPath } from '../lib/navigateRef.ts';
import { announceStatus } from '../state/announce.ts';
import { MAX_TOASTS, useToasts, type Toast } from '../state/toasts.ts';
import { EDGE, iconFor } from './toastIcons.tsx';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** How long a toast stays when nobody is pointing at or focusing the stack. */
export const TOAST_MS = 9_000;

/** Count down `ms` of unpaused time, then call `onExpire`; time already spent is kept across pauses. */
function useCountdown(ms: number, paused: boolean, onExpire: () => void): void {
  const left = useRef(ms);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    if (paused) return;
    const began = Date.now();
    const timer = setTimeout(() => expire.current(), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(0, left.current - (Date.now() - began));
    };
  }, [paused]);
}

function ToastCard({ toast, paused }: { toast: Toast; paused: boolean }): React.JSX.Element {
  const dismiss = useToasts((s) => s.dismiss);
  useCountdown(TOAST_MS, paused, () => dismiss(toast.id));
  return (
    <li
      className={cn(
        'pointer-events-auto flex items-start gap-2.5 rounded-lg border border-l-4 border-border-subtle bg-surface-overlay p-3 shadow-md',
        'animate-in fade-in-0 slide-in-from-top-2',
        EDGE[toast.tone],
      )}
    >
      <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4">
        {iconFor(toast.kind)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{toast.title}</p>
        <p className="mt-0.5 line-clamp-2 text-xs text-ink-muted">{toast.body}</p>
        <Button
          variant="outline"
          size="xs"
          className="tap-target mt-2"
          onClick={() => {
            openPath(`/c/${toast.conversationId}`);
            dismiss(toast.id);
          }}
        >
          Open
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Dismiss: ${toast.title}`}
        className="tap-target shrink-0"
        onClick={() => dismiss(toast.id)}
      >
        <X />
      </Button>
    </li>
  );
}

/** What each kind of notice is called when several of one kind pile up. */
const PLURAL: Record<Toast['kind'], string> = {
  answer: 'answers ready',
  needs_you: 'need you',
  answer_failed: 'answers failed',
  job_completed: 'calculations finished',
  job_failed: 'calculations failed',
  job_ended: 'calculations ended',
};

/**
 * What a burst of notices adds up to, with the noun of what happened ("3 answers ready"); mixed
 * kinds are just "3 updates", because a sum of different things has no better name.
 */
export function summarise(items: readonly Toast[]): string {
  const kinds = new Set(items.map((t) => t.kind));
  const [only] = [...kinds];
  return only && kinds.size === 1
    ? `${items.length} ${PLURAL[only]}`
    : `${items.length} ${items.length === 1 ? 'update' : 'updates'}`;
}

/** Several at once are one card: the board lists them, so the stack does not cover the page. */
function BurstCard({
  items,
  paused,
}: {
  items: readonly Toast[];
  paused: boolean;
}): React.JSX.Element {
  const dismiss = useToasts((s) => s.dismiss);
  const tone = items.some((t) => t.tone === 'danger')
    ? 'danger'
    : items.some((t) => t.tone === 'warn')
      ? 'warn'
      : 'ok';
  const all = (): void => items.forEach((t) => dismiss(t.id));
  useCountdown(TOAST_MS, paused, all);
  const said = summarise(items);
  // The stack is not a live region; the burst is said once, as one sentence with its count.
  useEffect(() => {
    announceStatus(`${said}. Open the board to see them.`);
  }, [said]);
  return (
    <li
      className={cn(
        'pointer-events-auto flex items-center gap-2.5 rounded-lg border border-l-4 border-border-subtle bg-surface-overlay p-3 shadow-md',
        'animate-in fade-in-0 slide-in-from-top-2',
        EDGE[tone],
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{said}</p>
        <Button
          variant="outline"
          size="xs"
          className="tap-target mt-2"
          onClick={() => {
            openPath('/activity');
            all();
          }}
        >
          Open board
        </Button>
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss these notices"
        className="tap-target shrink-0"
        onClick={all}
      >
        <X />
      </Button>
    </li>
  );
}

export function Toasts(): React.JSX.Element {
  const items = useToasts((s) => s.items);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const region = useRef<HTMLElement>(null);
  /** Focus was inside the stack and has not been taken anywhere else on purpose. */
  const held = useRef(false);
  // A focused control that is replaced (two notices folding into one, a dismissal) takes focus
  // with it to the page; the stack hands it to the next control it has, else keeps it on itself.
  useEffect(() => {
    if (!held.current || document.activeElement !== document.body) return;
    const next = region.current?.querySelector<HTMLElement>('button');
    if (next) next.focus();
    else {
      held.current = false;
      setFocused(false);
    }
  }, [items]);
  return (
    <section
      ref={region}
      aria-label="Notifications"
      // Under the header, wherever it ends (`--topbar-bottom`; two rows on a phone), where nothing
      // is being typed: the bottom edge is the composer and its Send button, and at 200% zoom the
      // stack would cover the whole of it.
      className="pointer-events-none fixed top-[calc(var(--topbar-bottom,3.5rem)+0.5rem)] right-4 left-4 z-40 flex justify-end sm:left-auto"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => {
        held.current = true;
        setFocused(true);
      }}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        // Focus that went nowhere (the control was removed) is still the stack's to place.
        if (e.relatedTarget !== null) held.current = false;
        setFocused(false);
      }}
    >
      <ol className="flex w-full max-w-[calc(100vw-2rem)] flex-col gap-2 sm:w-96">
        {items.length >= MAX_TOASTS ? (
          <BurstCard items={items} paused={hovered || focused} />
        ) : (
          items.map((toast) => (
            <ToastCard key={toast.id} toast={toast} paused={hovered || focused} />
          ))
        )}
      </ol>
    </section>
  );
}
