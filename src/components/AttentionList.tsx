/**
 * The conversations behind one attention capsule, as menu items: the glyph, the title and the live
 * line (elapsed time, and "still running 42 min" for an answer that has overrun), under the lane's
 * title. Where something waits for the person, "Go to next" opens the one that has waited longest
 * and says for how long; a new result shows its headline under the line. Loaded when a capsule is
 * first opened.
 */

import { markConversationChosen } from '../state/menuFocus.ts';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useChatStore } from '../state/chatStore.ts';
import { idsInLane, statusOf, type Lane } from '../state/conversationStatus.ts';
import { resultHeadline } from '../state/notifyEvents.ts';
import { relativeTime } from '../lib/format.ts';
import { announceStatus } from '../state/announce.ts';
import { useConversationStatus } from '../hooks/useConversationStatus.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { LiveLine } from './LiveLine.tsx';
import { RunProgress } from './RunProgress.tsx';
import { InlineCard, useCanDecideInline } from './InlineCard.tsx';
import { StatusGlyph, STATE_LABEL } from './chem/StatusGlyph.tsx';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';

const TITLE: Record<Lane, string> = {
  needs: 'Needs you',
  running: 'Running',
  new: 'New results',
};

const EMPTY: Record<Lane, string> = {
  needs: 'Nothing needs you.',
  running: 'Nothing is running.',
  new: 'No new results.',
};

function Entry({
  id,
  lane,
  onOpen,
}: {
  id: string;
  lane: Lane;
  onOpen: (id: string) => void;
}): React.JSX.Element {
  const title = useChatStore((s) => s.conversations[id]?.title ?? '');
  const status = useConversationStatus(id);
  const headline = useChatStore((s) => {
    const conv = s.conversations[id];
    return lane === 'new' && conv ? resultHeadline(conv, s.jobFeed) : '';
  });
  const [expanded, setExpanded] = useState(false);
  const canDecide = useCanDecideInline(id) && lane === 'needs';
  return (
    <>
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
          {headline && <span className="block max-w-64 truncate text-xs">{headline}</span>}
          {status.state === 'calculating' && <RunProgress />}
        </span>
        <span className="sr-only-live">{STATE_LABEL[status.state]}</span>
      </DropdownMenuItem>
      {canDecide && (
        <>
          {/* Kept open on select: expanding is not choosing a conversation. */}
          <DropdownMenuItem
            aria-expanded={expanded}
            className="ml-6 py-1 text-xs"
            onSelect={(e) => {
              e.preventDefault();
              setExpanded((v) => !v);
            }}
          >
            {expanded ? 'Collapse' : 'Expand to decide'}
            <span className="sr-only-live">{` ${title}`}</span>
          </DropdownMenuItem>
          {expanded && (
            <div className="mx-2 mb-1 w-80 max-w-[calc(100vw-3rem)]">
              <InlineCard conversationId={id} onOpen={() => onOpen(id)} />
            </div>
          )}
        </>
      )}
    </>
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
  // Who has waited longest, for "Go to next": a state's own start, so a question counts from when
  // it was asked and a failure from when it failed.
  const oldest = useMemo(() => {
    if (lane === 'running') return null;
    const s = useChatStore.getState();
    let found: { id: string; since: number } | null = null;
    for (const id of ids) {
      const conv = s.conversations[id];
      const since = conv ? (statusOf(s, id, visible)?.since ?? null) : null;
      if (since !== null && (found === null || since < found.since)) found = { id, since };
    }
    return found;
  }, [lane, visible, ids]);
  const open = (id: string): void => {
    void navigate(`/c/${id}`);
    announceStatus(`Opened ${useChatStore.getState().conversations[id]?.title ?? 'conversation'}.`);
    markConversationChosen();
  };
  return (
    <>
      <DropdownMenuLabel>{TITLE[lane]}</DropdownMenuLabel>
      {ids.length === 0 ? (
        <p className="px-2 py-1.5 text-xs text-ink-muted">{EMPTY[lane]}</p>
      ) : (
        <>
          {oldest && (
            <>
              <DropdownMenuItem onSelect={() => open(oldest.id)} className="font-medium">
                Go to next
                <span className="ml-auto text-2xs font-normal text-ink-subtle">
                  {`oldest · ${relativeTime(oldest.since)}`}
                </span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {ids.map((id) => (
            <Entry key={id} id={id} lane={lane} onOpen={open} />
          ))}
        </>
      )}
    </>
  );
}
