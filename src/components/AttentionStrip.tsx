/**
 * The top bar's attention strip: how many conversations need the person, are running, or hold a
 * new result, as three capsules (a glyph and a number each; colour is never the only carrier). A
 * capsule with something in it opens the list of those conversations. The lanes are those of
 * `conversationStatus.ts`, the same as the sidebar's strip, the tab title and the board. Alt+Shift+↓
 * jumps to the next that needs the person without opening anything. From `sm` up each capsule says
 * its words as well; while the service is unreachable the counts are marked as possibly stale and
 * an empty lane reads "–", not a zero nobody has checked.
 */

import { TriangleAlert } from 'lucide-react';
import { focusComposerAfterChoice } from '../state/menuFocus.ts';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { laneCountsKey, type Lane } from '../state/conversationStatus.ts';
import { stripHintKey } from '../state/storageKeys.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { altName, modKey } from '../hooks/useShortcuts.ts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/** What the strip says while the service does not answer: the counts are this browser's last knowledge. */
const STALE = 'Can’t reach the service — counts may be out of date.';

const AttentionList = lazy(() => import('./AttentionList.tsx'));

/** `one` / `many` name the count for assistive tech; `short` is what the capsule shows from `sm` up. */
const WORDS: Record<Lane, { one: string; many: string; short: string; hint: string }> = {
  needs: {
    one: 'needs you',
    many: 'need you',
    short: 'need you',
    hint: `${modKey()} + ${altName()} + ↓ goes to the next`,
  },
  running: {
    one: 'running',
    many: 'running',
    short: 'running',
    hint: 'Answers and calculations in flight',
  },
  new: {
    one: 'new result',
    many: 'new results',
    short: 'new',
    hint: 'Finished, not yet looked at',
  },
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
  return <span data-dot="" className="size-2 rounded-full bg-brand" />;
}

/**
 * The mark on counts that may be out of date: a glyph and words, so it is not carried by colour.
 * `words` shows the text at every width; the strip, short of room, shows it from `sm`.
 */
export function StaleMark({ words = false }: { words?: boolean }): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-1 pr-1 text-xs text-warn-ink">
      <TriangleAlert aria-hidden className="size-3.5" />
      <span className={words ? undefined : 'hidden sm:inline'}>last known</span>
      <span className="sr-only-live">{STALE}</span>
    </span>
  );
}

function Capsule({
  lane,
  count,
  revision,
  stale,
}: {
  lane: Lane;
  count: number;
  revision: string;
  stale: boolean;
}): React.JSX.Element {
  const words = WORDS[lane];
  // An empty lane of a stale strip is not "0": nothing has been able to check.
  const label =
    stale && count === 0
      ? `${words.short}: not known`
      : `${count} ${count === 1 ? words.one : words.many}`;
  const body = (
    <>
      <Glyph lane={lane} live={count > 0 && !stale} />
      <span className="tabular-nums">{stale && count === 0 ? '–' : count}</span>
      <span className="hidden sm:inline">
        {/* A space in the text, so the visible name reads "2 new" and the accessible name starts with it. */}
        {` ${lane === 'needs' && count === 1 ? words.one : words.short}`}
      </span>
    </>
  );
  const look = cn(
    'inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium',
    count === 0
      ? 'border-transparent text-ink-subtle [&_svg]:text-ink-subtle [&_[data-dot]]:bg-ink-subtle'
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
      <DropdownMenuContent
        align="start"
        className="max-h-80 overflow-y-auto"
        onCloseAutoFocus={focusComposerAfterChoice}
      >
        <Suspense fallback={<p className="px-2 py-1.5 text-xs text-ink-muted">Reading…</p>}>
          <AttentionList lane={lane} revision={revision} />
        </Suspense>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** How long the touch hint stays up. */
export const STRIP_HINT_MS = 8_000;

/**
 * Whether to show the touch hint now: once per account, on a coarse pointer, when a count is there
 * to tap. A hover tooltip says what a count opens, and a finger cannot hover, so this says it
 * once. The flag is written when the hint is shown, so a reload does not repeat it.
 */
function useTouchHint(anything: boolean): boolean {
  const [shown, setShown] = useState(false);
  const account = useChatStore((s) => s.viewer);
  useEffect(() => {
    if (!anything || !window.matchMedia?.('(pointer: coarse)').matches) return;
    const key = stripHintKey(account);
    // Decided after the commit, not in the effect body, so showing it is not a cascading render.
    const timer = setTimeout(() => {
      try {
        if (localStorage.getItem(key)) return;
        localStorage.setItem(key, '1');
      } catch {
        // Storage blocked: the hint is shown, and may be shown again.
      }
      setShown(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [anything, account]);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(false), STRIP_HINT_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  return shown;
}

export function AttentionStrip({ stale = false }: { stale?: boolean }): React.JSX.Element {
  const visible = useDocumentVisible();
  // The counts include runs the activity snapshot reports, which the chat store cannot signal.
  useKnownJobsRevision();
  const key = useChatStore((s) => laneCountsKey(s, visible));
  const [needs = 0, running = 0, fresh = 0] = key.split('.').map(Number);
  const hint = useTouchHint(needs + running + fresh > 0);
  return (
    <div
      role="group"
      id="attention"
      tabIndex={-1}
      aria-label="What needs attention"
      className="relative flex items-center gap-0.5"
    >
      {/* Staleness is a mark and words, not a fade: faded text fails contrast. */}
      {stale && <StaleMark />}
      <Capsule lane="needs" count={needs} revision={key} stale={stale} />
      <Capsule lane="running" count={running} revision={key} stale={stale} />
      <Capsule lane="new" count={fresh} revision={key} stale={stale} />
      {hint && (
        <span
          data-strip-hint=""
          className="absolute top-full left-0 z-30 mt-1 rounded-md border border-border-subtle bg-surface-overlay px-2.5 py-1.5 text-xs whitespace-nowrap text-ink shadow-md"
        >
          Tap a count to see what needs you
        </span>
      )}
    </div>
  );
}
