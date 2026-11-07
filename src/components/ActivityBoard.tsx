/**
 * The activity board (`/activity`), laid out as triage: what needs you across every project, what
 * finished while you were away, then a card per project (the most pressing first) with what is
 * running and what finished today. Built from this browser's own conversations and runs, and from
 * the account-wide snapshot when the service has one (then it also shows work in other tabs and on
 * other devices); it says which of the two it is showing. Every item is a link to its conversation.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router';
import { Activity, CircleCheck, CircleHelp, Loader, Plus, TriangleAlert } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.tsx';
import { keys, queryClient } from '../api/queryClient.ts';
import { STALE } from './AttentionStrip.tsx';
import { useChatStore } from '../state/chatStore.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
import { projectsEnabled, useProjects } from '../state/projects.ts';
import { refreshActivity, useActivitySnapshot } from '../state/activitySync.ts';
import {
  boardModel,
  boardTotals,
  type BoardCard,
  type BoardItem,
  type BoardModel,
  type CardLane,
} from '../state/activityBoard.ts';
import { activityAt } from '../state/turns.ts';
import { STATE_LABEL, StatusGlyph } from './chem/StatusGlyph.tsx';
import { ProjectMonogram } from './chem/ProjectDot.tsx';
import { LiveLine, OVERRUN_ANSWER_MS, stillRunning } from './LiveLine.tsx';
import { RunProgress } from './RunProgress.tsx';
import { InlineCard, useCanDecideInline } from './InlineCard.tsx';
import { formatElapsed, kindLabel, relativeTime } from '../lib/format.ts';
import { modKey } from '../hooks/useShortcuts.ts';
import { useNow } from '../lib/ticker.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/chem/Feedback';
import { cn } from '@/lib/utils';

/** The two lanes a project card holds; each says its state in words and in an icon. */
const LANES: {
  lane: CardLane;
  title: string;
  icon: React.ReactNode;
  edge: string;
}[] = [
  {
    lane: 'running',
    title: 'Running',
    icon: <Loader className="text-brand" />,
    edge: 'border-l-brand',
  },
  {
    lane: 'finished',
    title: 'Finished today',
    icon: <CircleCheck className="text-ok" />,
    edge: 'border-l-ok',
  },
];

/** Past this many in a lane the rest sit behind a button, so one busy project does not push the others away. */
const LANE_SHOWN = 5;

function RunLine({ run }: { run: BoardItem['runs'][number] }): React.JSX.Element {
  const now = useNow();
  const age = run.startedAt === null ? null : now - run.startedAt;
  return (
    <>
      <span className="block truncate text-2xs text-ink-subtle">
        {/* The kind as a person reads it; the run's id is on its own page, not in the way here. */}
        {[kindLabel(run.kind), run.planStep].filter(Boolean).join(' · ')}
        {age !== null && (
          <span aria-hidden>
            {` · ${age >= OVERRUN_ANSWER_MS ? stillRunning(age) : formatElapsed(age)}`}
          </span>
        )}
      </span>
      <RunProgress />
    </>
  );
}

export function ItemRow({
  item,
  showProject = false,
  showWhen = false,
}: {
  item: BoardItem;
  /** Name the project: for rows lifted out of their project's card. */
  showProject?: boolean;
  /** Say when it ended, for the "while you were away" strip. */
  showWhen?: boolean;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const canDecide = useCanDecideInline(item.id) && item.lane === 'needs';
  const panel = `decide-${item.id}`;
  const toggle = useRef<HTMLButtonElement>(null);
  return (
    <li>
      <Link
        to={`/c/${item.id}`}
        className="focus-ring flex items-start gap-2 rounded-lg p-2 transition-colors hover:bg-surface-sunken"
      >
        <StatusGlyph
          state={item.status.state}
          runningJobs={item.status.runningJobs}
          spoken={false}
          className="mt-0.5"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            {/* The title keeps its width (up to three quarters of the row); the project name, which
                the monogram already stands for, gives way first. */}
            <span
              className={cn(
                'max-w-[75%] shrink-0 truncate text-sm',
                item.unread || item.lane === 'needs' ? 'font-semibold' : 'font-medium',
              )}
            >
              {item.title}
            </span>
            {showProject && item.project && (
              <>
                <ProjectMonogram name={item.project.name} color={item.project.color} />
                <span
                  aria-hidden
                  title={item.project.name}
                  className="hidden min-w-0 truncate text-2xs text-ink-muted sm:inline"
                >
                  {item.project.name}
                </span>
              </>
            )}
            <span className="sr-only-live">
              {` ${STATE_LABEL[item.status.state]}${showProject && item.project ? ` ${item.project.name}.` : ''}`}
            </span>
          </span>
          {item.elsewhere ? (
            <span className="block truncate text-xs text-ink-muted">
              Answering in another tab or device
            </span>
          ) : showWhen && item.status.since !== null ? (
            <span className="block truncate text-xs text-ink-muted">
              {`${item.status.line} · ${relativeTime(item.status.since)}`}
            </span>
          ) : (
            <LiveLine
              status={item.status}
              fallback=""
              className="block truncate text-xs text-ink-muted"
            />
          )}
          {item.step && (
            <span className="block truncate text-2xs text-ink-subtle">{item.step}</span>
          )}
          {item.runs.map((run) => (
            <RunLine key={run.jobId} run={run} />
          ))}
          {/* What came out, as plain text: a bordered chip here read as a button that did nothing. */}
          {item.summary && (
            <span
              className={cn(
                'mt-0.5 block truncate text-xs',
                item.unread ? 'font-medium text-ink' : 'text-ink-muted',
              )}
            >
              {item.summary}
            </span>
          )}
        </span>
      </Link>
      {canDecide && (
        <div className="pb-2 pl-8">
          <Button
            ref={toggle}
            variant="outline"
            size="xs"
            aria-expanded={open}
            aria-controls={panel}
            onClick={() => {
              setOpen((v) => !v);
              if (open) toggle.current?.focus();
            }}
          >
            {open ? 'Collapse' : 'Review and decide'}
          </Button>
          {open && (
            <div id={panel} className="mt-2">
              <InlineCard conversationId={item.id} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function LaneList({
  lane,
  items,
}: {
  lane: (typeof LANES)[number];
  items: BoardItem[];
}): React.JSX.Element | null {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, LANE_SHOWN);
  return (
    <section className={cn('border-l-2 pl-2', lane.edge)}>
      <h4 className="flex items-center gap-1.5 px-2 pt-1 text-2xs font-semibold tracking-wide text-ink-muted uppercase">
        <span aria-hidden className="[&_svg]:size-3.5">
          {lane.icon}
        </span>
        {lane.title}
        <Badge tone="neutral" className="px-1 py-0 text-2xs">
          {items.length}
        </Badge>
      </h4>
      <ul>
        {shown.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </ul>
      {items.length > LANE_SHOWN && (
        <Button variant="ghost" size="xs" className="ml-1" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${items.length - LANE_SHOWN} more`}
        </Button>
      )}
    </section>
  );
}

function ProjectCard({ card }: { card: BoardCard }): React.JSX.Element {
  return (
    <section
      aria-label={card.name}
      className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-surface-raised p-3 shadow-xs"
    >
      <h3 className="flex items-start gap-2 px-1 text-sm font-semibold">
        {card.project && <ProjectMonogram name={card.project.name} color={card.project.color} />}
        <span className="min-w-0 break-words" title={card.name}>
          {card.name}
        </span>
      </h3>
      {LANES.map((lane) => (
        <LaneList key={lane.lane} lane={lane} items={card.lanes[lane.lane]} />
      ))}
    </section>
  );
}

/** The two sections that span the page: what needs the person, and what finished unseen. */
export function Strip({
  title,
  icon,
  tone,
  items,
  showWhen,
}: {
  title: string;
  icon: React.ReactNode;
  tone: string;
  items: BoardItem[];
  showWhen: boolean;
}): React.JSX.Element | null {
  const [all, setAll] = useState(false);
  if (items.length === 0) return null;
  const shown = all ? items : items.slice(0, 6);
  return (
    <section aria-label={title} className={cn('mb-4 rounded-xl border p-3', tone)}>
      <h3 className="flex items-center gap-2 px-1 text-sm font-semibold">
        <span aria-hidden className="[&_svg]:size-4">
          {icon}
        </span>
        {title}
        <Badge tone="neutral" className="px-1 py-0 text-2xs">
          {items.length}
        </Badge>
      </h3>
      <ul className="mt-1 grid grid-cols-1 gap-x-4 lg:grid-cols-2">
        {shown.map((item) => (
          <ItemRow key={item.id} item={item} showProject showWhen={showWhen} />
        ))}
      </ul>
      {items.length > 6 && (
        <Button variant="ghost" size="xs" className="ml-1" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show ${items.length - 6} more`}
        </Button>
      )}
    </section>
  );
}

/** Nothing running or waiting: the way back into recent work, and the way to jump to any of it. */
function EmptyBoard({ complete }: { complete: boolean }): React.JSX.Element {
  const navigate = useNavigate();
  // The conversations last worked in, as a primitive-keyed list read once per mount.
  const recent = useChatStore((s) =>
    s.order
      .map((id) => s.conversations[id])
      .filter((c): c is NonNullable<typeof c> => c !== undefined && c.messages.length > 0)
      .sort((a, b) => activityAt(b) - activityAt(a))
      .slice(0, 5)
      .map((c) => `${c.id}\u0000${c.title}`)
      .join('\u0001'),
  );
  const rows = recent
    ? recent.split('\u0001').map((r) => r.split('\u0000') as [string, string])
    : [];
  return (
    <div className="rounded-xl border border-dashed border-border-strong p-6">
      <p className="text-sm font-medium">
        {/* Without the account's snapshot this is only what this browser knows: not a claim about
            work started in another tab or on another device. */}
        {complete
          ? 'All quiet. Nothing is running or waiting on you.'
          : 'All quiet in this browser. Work started elsewhere is not shown.'}
      </p>
      {rows.length > 0 && (
        <>
          <h3 className="mt-4 text-2xs font-semibold tracking-wide text-ink-muted uppercase">
            Pick up where you left off
          </h3>
          <ul className="mt-1">
            {rows.map(([id, title]) => (
              <li key={id}>
                <Link
                  to={`/c/${id}`}
                  className="focus-ring block truncate rounded-lg px-2 py-1.5 text-sm hover:bg-surface-sunken"
                >
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          onClick={() => void navigate(`/c/${useChatStore.getState().createConversation()}`)}
        >
          <Plus />
          New conversation
        </Button>
        <span className="text-xs text-ink-muted">
          or press{' '}
          <kbd className="rounded border border-border-subtle px-1 font-sans">{modKey()} K</kbd> to
          jump to any conversation
        </span>
      </div>
    </div>
  );
}

/** "Good morning, Mara." from the clock and the account's first name; no name, no comma. */
export function greeting(at: Date, name?: string | null): string {
  const hour = at.getHours();
  const part =
    hour < 5
      ? 'Good evening'
      : hour < 12
        ? 'Good morning'
        : hour < 18
          ? 'Good afternoon'
          : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}.` : `${part}.`;
}

/**
 * The board's data and how it is kept fresh, for every screen that shows it (the board and the
 * overview): the model from this browser's conversations and the account-wide snapshot, polled
 * gently while the screen is open and in front, and the sentence saying which of the two it is.
 */
export function useBoard(): {
  model: BoardModel;
  totals: ReturnType<typeof boardTotals>;
  source: string;
  asked: boolean;
  snapshot: ReturnType<typeof useActivitySnapshot.getState>['result'];
  account: string | null | undefined;
  /** The service is unreachable or its snapshot is not answering: the counts are last known. */
  stale: boolean;
} {
  const { auth, ready } = useAuth();
  const visible = useDocumentVisible();
  const enabled = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  const snapshot = useActivitySnapshot((s) => s.result);
  const activity = snapshot?.state === 'ok' ? snapshot.activity : null;
  // The top bar's probe, read and never started from here. With the service unreachable, or its
  // snapshot not answering, the counts are what this browser last knew.
  const reachable = useSyncExternalStore(
    (notify) => queryClient.getQueryCache().subscribe(notify),
    () => queryClient.getQueryData<boolean>(keys.health),
  );
  const stale = reachable === false || snapshot?.state === 'failed';
  // The cards as one string, so a token flush that changes nothing here renders nothing.
  // The runs the snapshot reports are counted by the status model, which the chat store cannot signal.
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const key = useChatStore((s) =>
    JSON.stringify(boardModel(s, enabled ? projects : null, activity, Date.now())),
  );
  const model = useMemo(() => JSON.parse(key) as BoardModel, [key]);
  const totals = boardTotals(model);
  const [asked, setAsked] = useState(false);

  // Read the account-wide snapshot on opening; the page's own poll keeps it current after that.
  useEffect(() => {
    if (!ready || !visible) return;
    let stopped = false;
    void refreshActivity(auth).then(() => {
      if (!stopped) setAsked(true);
    });
    return () => {
      stopped = true;
    };
  }, [auth, ready, visible]);

  const source =
    snapshot?.state === 'ok'
      ? 'Includes work in your other tabs and on your other devices.'
      : snapshot
        ? snapshot.state === 'failed'
          ? 'The service did not answer, so this shows only what this browser knows.'
          : 'This browser only: work started in another tab or on another device is not shown.'
        : '';
  return { model, totals, source, asked, snapshot, account: auth.account?.name, stale };
}

export function ActivityBoard(): React.JSX.Element {
  const { model, totals, source, asked, snapshot, account, stale } = useBoard();
  const empty = model.cards.length === 0 && model.needs.length === 0 && model.away.length === 0;

  return (
    // `relative`: a row's screen-reader-only text is positioned absolutely, and without a
    // positioned scroller its containing block is outside it, so it escapes the clip and makes the
    // page scroll as soon as the content above it grows.
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-wide px-4 py-8">
        <h2 className="mb-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
          <Activity aria-hidden className="size-6" /> Activity
        </h2>
        <p className="mb-1 text-base text-ink">{greeting(new Date(), account)}</p>
        {stale && (
          <p className="mb-1 inline-flex items-center gap-1 text-xs text-warn-ink">
            <TriangleAlert aria-hidden className="size-3.5" />
            last known
            <span className="sr-only-live">{STALE}</span>
          </p>
        )}
        {!empty && (
          <p className="mb-1 text-sm text-ink-muted" aria-live="off">
            {[
              totals.needs > 0 && `${totals.needs} ${totals.needs === 1 ? 'needs' : 'need'} you`,
              totals.running > 0 && `${totals.running} running`,
              totals.fresh > 0 && `${totals.fresh} new`,
              totals.finished > 0 && `${totals.finished} finished today`,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        <p className="mb-6 text-xs text-ink-subtle">
          {asked || snapshot ? source : <Loading size="xs">Checking your other devices…</Loading>}
        </p>

        {empty ? (
          <EmptyBoard complete={snapshot?.state === 'ok'} />
        ) : (
          <>
            <Strip
              title="Needs you"
              icon={<CircleHelp className="text-warn" />}
              tone="border-warn/40 bg-warn-soft/40"
              items={model.needs}
              showWhen={false}
            />
            <Strip
              title="Finished while you were away"
              icon={<CircleCheck className="text-ok" />}
              tone="border-border-subtle bg-surface-raised"
              items={model.away}
              showWhen
            />
            {model.cards.length > 0 && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {model.cards.map((card) => (
                  <ProjectCard key={card.key} card={card} />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
