/**
 * What the app told the person, and how it may: the last notices (so one that timed out or
 * was dismissed is not lost, and they survive a reload) and the notification settings. Loaded when
 * first opened, from the bell or the account menu.
 */

import { useEffect } from 'react';
import { openPath } from '../lib/navigateRef.ts';
import { relativeTime } from '../lib/format.ts';
import { useToasts } from '../state/toasts.ts';
import { KIND_ICON, KIND_WORD } from './toastIcons.tsx';
import { NotifyToggle } from '@/components/chem/NotifyToggle';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';

export default function NotificationsPanel({
  open,
  onOpenChange,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What held the menu that opened this: the menu item is gone by the time the panel closes. */
  returnFocusTo?: React.RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const history = useToasts((s) => s.history);
  const markSeen = useToasts((s) => s.markSeen);
  // Opening the list is reading it: the bell's count starts again from here.
  useEffect(() => {
    if (open) markSeen();
  }, [open, markSeen]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        titleVisible
        onCloseAutoFocus={(event) => {
          if (!returnFocusTo?.current) return;
          event.preventDefault();
          returnFocusTo.current.focus();
        }}
        title="Notifications"
        description="The latest notices, newest first, and the notification settings."
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <section aria-labelledby="notices-recent">
            <h2 id="notices-recent" className="mb-2 text-sm font-semibold">
              Recent
            </h2>
            {history.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Nothing yet. Work that finishes in a conversation you are not looking at is listed
                here.
              </p>
            ) : (
              <ul className="divide-y divide-border-subtle">
                {history.map((notice) => (
                  <li key={notice.id} className="flex items-start gap-2.5 py-2">
                    <span aria-hidden className="mt-0.5 shrink-0 [&_svg]:size-4">
                      {KIND_ICON[notice.kind]}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">
                        {KIND_WORD[notice.kind]}
                        <span className="ml-2 text-2xs font-normal text-ink-subtle">
                          {relativeTime(notice.at)}
                        </span>
                      </p>
                      <p className="line-clamp-2 text-xs text-ink-muted">{notice.body}</p>
                    </div>
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        openPath(`/c/${notice.conversationId}`);
                        onOpenChange(false);
                      }}
                    >
                      Open
                      <span className="sr-only-live">{` ${notice.title}`}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section
            aria-labelledby="notices-settings"
            className="border-t border-border-subtle pt-3"
          >
            <h2 id="notices-settings" className="mb-2 text-sm font-semibold">
              Settings
            </h2>
            <NotifyToggle />
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
