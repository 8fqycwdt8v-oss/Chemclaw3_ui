/**
 * The conversations behind one attention capsule, as menu items: the glyph, the title and the live
 * line (elapsed time, and "still running 42 min" for an answer that has overrun). Loaded when a
 * capsule is first opened.
 */

import { useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useChatStore } from '../state/chatStore.ts';
import { idsInLane, type Lane } from '../state/conversationStatus.ts';
import { announceStatus } from '../state/announce.ts';
import { useConversationStatus } from '../hooks/useConversationStatus.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { LiveLine } from './LiveLine.tsx';
import { StatusGlyph, STATE_LABEL } from './chem/StatusGlyph.tsx';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

const EMPTY: Record<Lane, string> = {
  needs: 'Nothing needs you.',
  running: 'Nothing is running.',
  new: 'No new results.',
};

function Entry({ id, onOpen }: { id: string; onOpen: (id: string) => void }): React.JSX.Element {
  const title = useChatStore((s) => s.conversations[id]?.title ?? '');
  const status = useConversationStatus(id);
  return (
    <DropdownMenuItem onSelect={() => onOpen(id)} className="items-start gap-2">
      <StatusGlyph
        state={status.state}
        runningJobs={status.runningJobs}
        spoken={false}
        className="mt-0.5"
      />
      <span className="min-w-0 flex-1">
        <span className="block max-w-64 truncate text-sm">{title}</span>
        <span className="block max-w-64 truncate text-2xs text-ink-subtle">
          <LiveLine status={status} fallback="" />
        </span>
      </span>
      <span className="sr-only-live">{STATE_LABEL[status.state]}</span>
    </DropdownMenuItem>
  );
}

export default function AttentionList({
  lane,
  revision,
}: {
  lane: Lane;
  /** The lane counts, so the list is read again when they change while it is open. */
  revision: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const visible = useDocumentVisible();
  const ids = useMemo(
    () => idsInLane(useChatStore.getState(), lane, visible),
    // `revision` is the trigger: the ids are read from the store, which this does not subscribe to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lane, visible, revision],
  );
  const open = (id: string): void => {
    void navigate(`/c/${id}`);
    announceStatus(`Opened ${useChatStore.getState().conversations[id]?.title ?? 'conversation'}.`);
    // Where the next words go, once the route has rendered.
    requestAnimationFrame(() => document.getElementById('composer-input')?.focus());
  };
  if (ids.length === 0) {
    return <p className="px-2 py-1.5 text-xs text-ink-muted">{EMPTY[lane]}</p>;
  }
  return (
    <>
      {ids.map((id) => (
        <Entry key={id} id={id} onOpen={open} />
      ))}
    </>
  );
}
