/**
 * The top bar's attention strip: how many conversations need the person, are running, or hold a
 * new result, as three capsules (a glyph and a number each; colour is never the only carrier). A
 * capsule with something in it opens the list of those conversations. The lanes are those of
 * `conversationStatus.ts`, the same as the sidebar's strip, the tab title and the board. Alt+Shift+↓
 * jumps to the next that needs the person without opening anything.
 */

import { lazy, Suspense } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { laneCountsKey, type Lane } from '../state/conversationStatus.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const AttentionList = lazy(() => import('./AttentionList.tsx'));

const WORDS: Record<Lane, { one: string; many: string; hint: string }> = {
  needs: { one: 'needs you', many: 'need you', hint: 'Alt+Shift+↓ goes to the next' },
  running: { one: 'running', many: 'running', hint: 'Answers and calculations in flight' },
  new: { one: 'new result', many: 'new results', hint: 'Finished, not yet looked at' },
};

function Glyph({ lane, live }: { lane: Lane; live: boolean }): React.JSX.Element {
  if (lane === 'needs') {
    return (
      <svg viewBox="0 0 16 16" className="size-3.5 text-warn-ink" fill="currentColor">
        <path d="M8 1.5 14.5 8 8 14.5 1.5 8z" />
      </svg>
    );
  }
  if (lane === 'running') {
    return (
      <svg
        viewBox="0 0 16 16"
        className={cn('size-3.5 text-brand', live && 'animate-spin')}
        fill="none"
      >
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2.5" opacity="0.3" />
        <path
          d="M8 2a6 6 0 0 1 6 6"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return <span className="size-2 rounded-full bg-brand" />;
}

function Capsule({
  lane,
  count,
  revision,
}: {
  lane: Lane;
  count: number;
  revision: string;
}): React.JSX.Element {
  const words = WORDS[lane];
  const label = `${count} ${count === 1 ? words.one : words.many}`;
  const body = (
    <>
      <Glyph lane={lane} live={count > 0} />
      <span className="tabular-nums">{count}</span>
    </>
  );
  const look = cn(
    'inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium',
    count === 0
      ? 'border-transparent text-ink-subtle'
      : lane === 'needs'
        ? 'border-warn/40 bg-warn-soft text-warn-ink'
        : lane === 'new'
          ? 'border-brand/30 bg-brand-soft text-brand-ink'
          : 'border-border-subtle bg-surface-raised text-ink',
  );
  // Nothing in it: said, not offered.
  if (count === 0) {
    return (
      <span className={look}>
        <span aria-hidden className="inline-flex items-center gap-1">
          {body}
        </span>
        <span className="sr-only-live">{label}</span>
      </span>
    );
  }
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={label}
              className={cn(look, 'focus-ring tap-target hover:bg-surface-sunken')}
            >
              <span aria-hidden className="inline-flex items-center gap-1">
                {body}
              </span>
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{`${label} — ${words.hint}`}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
        <Suspense fallback={<p className="px-2 py-1.5 text-xs text-ink-muted">Reading…</p>}>
          <AttentionList lane={lane} revision={revision} />
        </Suspense>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AttentionStrip(): React.JSX.Element {
  const visible = useDocumentVisible();
  // The counts include runs the activity snapshot reports, which the chat store cannot signal.
  useKnownJobsRevision();
  const key = useChatStore((s) => laneCountsKey(s, visible));
  const [needs = 0, running = 0, fresh = 0] = key.split('.').map(Number);
  return (
    <div role="group" aria-label="What needs attention" className="flex items-center gap-0.5">
      <Capsule lane="needs" count={needs} revision={key} />
      <Capsule lane="running" count={running} revision={key} />
      <Capsule lane="new" count={fresh} revision={key} />
    </div>
  );
}
