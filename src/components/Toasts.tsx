/**
 * In-app notices for work that finished in another conversation: a short stack (three at most) in
 * a corner, each with an "Open" action. They hide on their own after a while, and stop hiding
 * while the pointer is over them or focus is inside, so nothing is gone before it can be read or
 * reached by keyboard. Below the dialogs and drawers (a modal covers them, so the switcher is never
 * half hidden). Not a live region of its own: the one announcer already says it
 * (`notifyEvents.deliver`), and a second would say it twice. Loaded when the first appears.
 */

import { useEffect, useRef, useState } from 'react';
import { CircleCheck, TriangleAlert, CircleHelp, X } from 'lucide-react';
import { openPath } from '../lib/navigateRef.ts';
import { useToasts, type Toast, type ToastTone } from '../state/toasts.ts';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** How long a toast stays when nobody is pointing at or focusing the stack. */
export const TOAST_MS = 9_000;

const ICON: Record<ToastTone, React.ReactNode> = {
  ok: <CircleCheck className="text-ok" />,
  warn: <CircleHelp className="text-warn" />,
  danger: <TriangleAlert className="text-danger" />,
};

const EDGE: Record<ToastTone, string> = {
  ok: 'border-l-ok',
  warn: 'border-l-warn',
  danger: 'border-l-danger',
};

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
        'animate-in fade-in-0 slide-in-from-top-2 sm:slide-in-from-bottom-2',
        EDGE[toast.tone],
      )}
    >
      <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4">
        {ICON[toast.tone]}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{toast.title}</p>
        <p className="mt-0.5 line-clamp-3 text-xs text-ink-muted">{toast.body}</p>
        <Button
          variant="outline"
          size="xs"
          className="mt-2"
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

export function Toasts(): React.JSX.Element {
  const items = useToasts((s) => s.items);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <section
      aria-label="Notifications"
      // Under the header on a phone, where the bottom edge is the composer and its Send button;
      // in the corner from `sm` up.
      className="pointer-events-none fixed top-[calc(env(safe-area-inset-top)+3.5rem)] right-4 left-4 z-40 flex justify-end sm:top-auto sm:bottom-4 sm:left-auto sm:pb-[env(safe-area-inset-bottom)]"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <ol className="flex w-full flex-col gap-2 sm:w-96">
        {items.map((toast) => (
          <ToastCard key={toast.id} toast={toast} paused={hovered || focused} />
        ))}
      </ol>
    </section>
  );
}
