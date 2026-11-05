/**
 * The activity board (`/activity`): what is running, waiting on you, finished today or failed,
 * one card per project. Built from this browser's own conversations and runs, and from the
 * account-wide snapshot when the service has one (then it also shows work in other tabs and on
 * other devices); it says which of the two it is showing. Every item is a link to its conversation.
 */

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Activity, CircleCheck, CircleHelp, Loader, TriangleAlert } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.tsx';
import { useChatStore } from '../state/chatStore.ts';
import { projectsEnabled, useProjects } from '../state/projects.ts';
import { refreshActivity, useActivitySnapshot } from '../state/activitySync.ts';
import {
  boardModel,
  boardTotals,
  type BoardCard,
  type BoardItem,
  type Lane,
} from '../state/activityBoard.ts';
import { STATE_LABEL, StatusGlyph } from './chem/StatusGlyph.tsx';
import { ProjectDot } from './chem/ProjectDot.tsx';
import { LiveLine } from './LiveLine.tsx';
import { formatElapsed } from '../lib/format.ts';
import { useNow } from '../lib/ticker.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/chem/Feedback';
import { cn } from '@/lib/utils';

/** How often the account-wide snapshot is read while the board is open and in front. */
export const BOARD_POLL_MS = 20_000;

/** Lanes in the order a person acts on them; each says its state in words and in an icon. */
const LANES: {
  lane: Lane;
  title: string;
  icon: React.ReactNode;
  edge: string;
  empty: string;
}[] = [
  {
    lane: 'needs',
    title: 'Needs you',
    icon: <CircleHelp className="text-warn" />,
    edge: 'border-l-warn',
    empty: '',
  },
  {
    lane: 'running',
    title: 'Running',
    icon: <Loader className="text-brand" />,
    edge: 'border-l-brand',
    empty: '',
  },
  {
    lane: 'finished',
    title: 'Finished today',
    icon: <CircleCheck className="text-ok" />,
    edge: 'border-l-ok',
    empty: '',
  },
  {
    lane: 'failed',
    title: 'Failed',
    icon: <TriangleAlert className="text-danger" />,
    edge: 'border-l-danger',
    empty: '',
  },
];

/** Past this many in a lane the rest sit behind a button, so one busy project does not push the others away. */
const LANE_SHOWN = 5;

function RunLine({ run }: { run: BoardItem['runs'][number] }): React.JSX.Element {
  const now = useNow();
  return (
    <span className="block truncate text-2xs text-ink-subtle">
      {[run.kind || 'Calculation', run.planStep].filter(Boolean).join(' · ')}
      {run.startedAt > 0 && <span aria-hidden>{` · ${formatElapsed(now - run.startedAt)}`}</span>}
    </span>
  );
}

function ItemRow({ item }: { item: BoardItem }): React.JSX.Element {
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
          <span
            className={cn('block truncate text-sm', item.unread ? 'font-semibold' : 'font-medium')}
          >
            {item.title}
            <span className="sr-only-live">{` ${STATE_LABEL[item.status.state]}`}</span>
          </span>
          {item.elsewhere ? (
            <span className="block truncate text-xs text-ink-muted">
              Answering in another tab or device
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
          {item.summary && (
            <Badge tone={item.unread ? 'brand' : 'neutral'} className="mt-1 max-w-full truncate">
              <span className="truncate">{item.summary}</span>
            </Badge>
          )}
        </span>
      </Link>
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
      <h3 className="flex items-center gap-2 px-1 text-sm font-semibold">
        {card.project && <ProjectDot color={card.project.color} />}
        <span className="truncate">{card.name}</span>
      </h3>
      {LANES.map((lane) => (
        <LaneList key={lane.lane} lane={lane} items={card.lanes[lane.lane]} />
      ))}
    </section>
  );
}

export function ActivityBoard(): React.JSX.Element {
  const { auth, ready } = useAuth();
  const visible = useDocumentVisible();
  const enabled = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  const snapshot = useActivitySnapshot((s) => s.result);
  const activity = snapshot?.state === 'ok' ? snapshot.activity : null;
  // The cards as one string, so a token flush that changes nothing here renders nothing.
  const key = useChatStore((s) =>
    JSON.stringify(boardModel(s, enabled ? projects : null, activity, Date.now())),
  );
  const cards = useMemo(() => JSON.parse(key) as BoardCard[], [key]);
  const totals = boardTotals(cards);
  const [asked, setAsked] = useState(false);

  // Read the account-wide snapshot now and gently while the board is open and in front.
  useEffect(() => {
    if (!ready || !visible) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = (): void => {
      void refreshActivity(auth).then(() => {
        if (stopped) return;
        setAsked(true);
        timer = setTimeout(tick, BOARD_POLL_MS);
      });
    };
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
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
  const empty = cards.length === 0;

  return (
    <div className="mx-auto w-full max-w-wide px-4 py-8">
      <h2 className="mb-1 flex items-center gap-2 text-2xl font-semibold tracking-tight">
        <Activity aria-hidden className="size-6" /> Activity
      </h2>
      <p className="mb-1 text-sm text-ink-muted" aria-live="off">
        {empty
          ? 'Nothing is running or waiting.'
          : [
              totals.needs > 0 && `${totals.needs} need${totals.needs === 1 ? 's' : ''} you`,
              totals.running > 0 && `${totals.running} running`,
              totals.finished > 0 && `${totals.finished} finished today`,
              totals.failed > 0 && `${totals.failed} failed`,
            ]
              .filter(Boolean)
              .join(' · ')}
      </p>
      <p className="mb-6 text-xs text-ink-subtle">
        {asked || snapshot ? source : <Loading size="xs">Checking your other devices…</Loading>}
      </p>

      {empty ? (
        <div className="rounded-xl border border-dashed border-border-strong p-8 text-center">
          <p className="text-sm font-medium">Nothing running.</p>
          <p className="mt-1 text-sm text-ink-muted">Start something and it shows up here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {cards.map((card) => (
            <ProjectCard key={card.key} card={card} />
          ))}
        </div>
      )}
    </div>
  );
}
