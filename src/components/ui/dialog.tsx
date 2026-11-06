/**
 * Centred modal panel, for a short task that sits over the page (the quick switcher). The edge
 * drawers are `sheet.tsx`; a question that needs an answer is `alert-dialog.tsx`.
 */

import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useReturnFocus } from './returnFocus';

export const Dialog = D.Root;

export function DialogContent({
  className,
  children,
  title,
  description,
  titleVisible = false,
  ...props
}: Omit<React.ComponentProps<typeof D.Content>, 'title'> & {
  /** Required: the panel is named for assistive tech, and by a visible heading when `titleVisible`. */
  title: string;
  description: string;
  /** Show the title as a heading with a Close button (a panel, as against a quick prompt). */
  titleVisible?: boolean;
}): React.JSX.Element {
  const focus = useReturnFocus(props);
  return (
    <D.Portal>
      <D.Overlay
        className={cn(
          'fixed inset-0 z-50 bg-ink/25 backdrop-blur-[2px]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
        )}
      />
      <D.Content
        data-slot="dialog-content"
        className={cn(
          'fixed top-[max(1rem,10svh)] left-1/2 z-50 flex max-h-[min(34rem,80svh)] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 flex-col',
          'overflow-hidden rounded-xl border border-border-subtle bg-surface-raised shadow-lg',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className,
        )}
        {...props}
        {...focus}
      >
        {titleVisible ? (
          <div className="flex items-center justify-between gap-3 border-b border-border-subtle px-4 py-3">
            <D.Title className="text-base font-semibold">{title}</D.Title>
            <D.Close
              aria-label="Close"
              className="tap-target focus-ring inline-flex size-6 items-center justify-center rounded-sm text-ink-muted hover:text-ink"
            >
              <X className="size-4" />
            </D.Close>
          </div>
        ) : (
          <D.Title className="sr-only-live">{title}</D.Title>
        )}
        <D.Description className="sr-only-live">{description}</D.Description>
        {children}
      </D.Content>
    </D.Portal>
  );
}
