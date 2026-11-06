/**
 * The conversations kept open, as a strip of links under the top bar. A link, not a tab widget: it
 * moves between addresses, so it is a navigation list (`aria-current` on the open one) and needs no
 * arrow-key model. Shown from two tabs up and from a medium window up; the sidebar and the switcher
 * stay the way in on a phone.
 */

import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import { X } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.tsx';
import { useChatStore } from '../state/chatStore.ts';
import { afterClosing, useTabs } from '../state/tabs.ts';
import { useConversationStatus } from '../hooks/useConversationStatus.ts';
import { STATE_LABEL, StatusGlyph } from './chem/StatusGlyph.tsx';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

function Tab({
  id,
  active,
  onClose,
}: {
  id: string;
  active: boolean;
  onClose: (id: string) => void;
}): React.JSX.Element | null {
  const title = useChatStore((s) => s.conversations[id]?.title);
  const status = useConversationStatus(id);
  if (title === undefined) return null;
  return (
    <li
      className={cn(
        'group/tab flex max-w-52 min-w-0 shrink-0 items-center rounded-lg border',
        active
          ? 'border-border-strong bg-surface-raised shadow-2xs'
          : 'border-transparent hover:bg-surface-sunken',
      )}
    >
      <Link
        to={`/c/${id}`}
        {...(active ? { 'aria-current': 'page' as const } : {})}
        className="focus-ring flex min-w-0 items-center gap-1.5 rounded-lg py-1 pr-1 pl-2 text-sm"
      >
        <StatusGlyph state={status.state} runningJobs={status.runningJobs} spoken={false} />
        <span className={cn('truncate', active ? 'font-medium' : 'text-ink-muted')}>{title}</span>
        {status.state !== 'idle' && <span className="sr-only">{STATE_LABEL[status.state]}</span>}
      </Link>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Close ${title}`}
        className="mr-1 shrink-0"
        onClick={() => onClose(id)}
      >
        <X />
      </Button>
    </li>
  );
}

export function TabStrip({ activeId }: { activeId: string | undefined }): React.JSX.Element | null {
  const navigate = useNavigate();
  // Until sign-in settles the store holds the anonymous slot; tabs opened then would be filed under
  // it and lost when the account's own list loads.
  const { settled } = useAuth();
  const viewer = useChatStore((s) => s.viewer);
  const ids = useTabs((s) => s.ids);
  const account = useTabs((s) => s.account);
  // Which of the listed conversations still exist, as one string so a token flush renders nothing.
  const present = useChatStore((s) => ids.filter((id) => s.conversations[id]).join(','));

  // Load the account's own list, and again if the account changes under the page.
  useEffect(() => {
    if (settled && account !== (viewer ?? null)) useTabs.getState().load(viewer ?? null);
  }, [settled, viewer, account]);

  // Visiting a conversation opens it as a tab.
  useEffect(() => {
    if (settled && account === (viewer ?? null) && activeId) {
      if (useChatStore.getState().conversations[activeId]) useTabs.getState().open(activeId);
    }
  }, [settled, viewer, activeId, account]);

  // A deleted conversation leaves the list.
  useEffect(() => {
    if (!settled) return;
    useTabs.getState().prune((id) => Boolean(useChatStore.getState().conversations[id]));
  }, [settled, present]);

  const shown = present ? present.split(',') : [];
  if (shown.length < 2) return null;

  const close = (id: string): void => {
    const target = afterClosing(shown, id);
    useTabs.getState().close(id);
    // Closing the one on screen moves to its neighbour; closing another changes nothing on screen.
    if (id === activeId && target) void navigate(`/c/${target}`);
  };

  return (
    <nav
      aria-label="Open conversations"
      className="hidden shrink-0 border-b border-border-subtle bg-surface-sunken/50 px-2 py-1 md:block"
    >
      <ul className="flex items-center gap-1 overflow-x-auto">
        {shown.map((id) => (
          <Tab key={id} id={id} active={id === activeId} onClose={close} />
        ))}
      </ul>
    </nav>
  );
}
