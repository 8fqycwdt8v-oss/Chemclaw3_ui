/**
 * The overview (`/overview`): where the day starts. A greeting, a box to start a new question, what
 * waits on the person (a plan can be decided here), then every conversation this browser holds,
 * grouped by project and filterable by who it belongs to and what it is doing, with running work,
 * finished work and shared conversations to the side.
 *
 * It reads the same status model as the sidebar and the board (`useBoard`, `overviewRows`); it adds
 * no second reading of what a conversation is doing. Its counts are counts of what this browser
 * holds, and it says so.
 */

import { skipToken } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  ArrowRight,
  CircleCheck,
  CircleHelp,
  FolderOpen,
  Loader,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { keys } from '../api/queryClient.ts';
import { useApiQuery } from '../api/queryClient.ts';
import type { ExhibitListOut } from '../../shared/exhibits.ts';
import type { SessionMembersOut } from '../../shared/wire.ts';
import { useChatStore } from '../state/chatStore.ts';
import { projectsEnabled, useProjects } from '../state/projects.ts';
import {
  countRows,
  FILTERS,
  filterRows,
  groupRows,
  overviewRows,
  type OverviewRow,
  type RowFilter,
} from '../state/overviewModel.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { relativeTime } from '../lib/format.ts';
import { greeting, ItemRow, Strip, useBoard } from './ActivityBoard.tsx';
import { STALE } from './AttentionStrip.tsx';
import { useBoardDecision } from './BoardDecision.tsx';
import { StatusGlyph, STATE_LABEL } from './chem/StatusGlyph.tsx';
import { ProjectMonogram } from './chem/ProjectDot.tsx';
import { Loading } from '@/components/chem/Feedback';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** Past this many in a group, the rest sit behind a button. */
const GROUP_SHOWN = 6;

/**
 * What the cache already knows of a conversation, and nothing it would have to fetch: reading these
 * for every row would be a request per row. A row shows an artefact count or a member count only
 * for a conversation whose artefacts or members were opened in this browser.
 */
function useCachedFacts(sessionId: string | null): {
  artefacts: number | null;
  members: number | null;
} {
  const exhibits = useApiQuery<ExhibitListOut>({
    queryKey: keys.exhibits(sessionId ?? ''),
    queryFn: skipToken,
  });
  const members = useApiQuery<SessionMembersOut>({
    queryKey: keys.members(sessionId ?? ''),
    queryFn: skipToken,
  });
  return {
    artefacts: sessionId && exhibits.data?.enabled ? (exhibits.data.exhibits ?? []).length : null,
    members: sessionId && members.data ? members.data.members.length : null,
  };
}

function SessionRow({ row }: { row: OverviewRow }): React.JSX.Element {
  const facts = useCachedFacts(row.sessionId);
  const { status } = row;
  return (
    <li>
      <Link
        to={`/c/${row.id}`}
        className="focus-ring flex items-start gap-2 rounded-lg px-2 py-2 transition-colors hover:bg-surface-sunken"
      >
        <StatusGlyph
          state={status.state}
          runningJobs={status.runningJobs}
          spoken={false}
          className="mt-0.5"
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{row.title}</span>
            {status.state !== 'idle' && (
              <span className="sr-only">{STATE_LABEL[status.state]}</span>
            )}
          </span>
          <span className="block truncate text-xs text-ink-muted">
            {[
              status.line,
              row.shared ? (row.owner ? `from ${row.owner}` : 'shared with you') : null,
              facts.members !== null && facts.members > 0 ? `shared with ${facts.members}` : null,
              facts.artefacts !== null
                ? `${facts.artefacts} ${facts.artefacts === 1 ? 'artefact' : 'artefacts'}`
                : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'No news'}
          </span>
        </span>
        <span className="shrink-0 pt-0.5 text-2xs text-ink-subtle">{relativeTime(row.at)}</span>
      </Link>
    </li>
  );
}

function Chips({
  value,
  counts,
  onChange,
}: {
  value: RowFilter;
  counts: Record<RowFilter, number>;
  onChange: (next: RowFilter) => void;
}): React.JSX.Element {
  return (
    <div role="group" aria-label="Show conversations" className="flex flex-wrap gap-1.5">
      {FILTERS.map(({ key, label }) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={cn(
            'focus-ring tap-target-coarse inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
            value === key
              ? 'border-ink bg-ink text-surface'
              : 'border-border-subtle bg-surface-raised text-ink-muted hover:border-border-strong hover:text-ink',
          )}
        >
          {label}
          <span className={value === key ? 'text-surface/80' : 'text-ink-subtle'}>
            {counts[key]}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The box that starts a conversation: the text is put in its message box, ready to send. */
function AskBox(): React.JSX.Element {
  const navigate = useNavigate();
  const projectsOn = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState('');
  const active = projects.filter((p) => !p.archived);

  const start = (): void => {
    const store = useChatStore.getState();
    const id = store.createConversation(projectId || null);
    // Left in the message box, not sent: the controls that shape a turn (dry run, agent profile)
    // are in the conversation, and a question should not leave before they could be seen.
    if (text.trim()) store.setDraft(id, text.trim());
    void navigate(`/c/${id}`);
  };

  return (
    <form
      aria-label="Start a new question"
      className="mb-6 rounded-xl border border-border-subtle bg-surface-raised p-3 shadow-xs"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <label htmlFor="overview-ask" className="sr-only">
        Ask a new question
      </label>
      <textarea
        id="overview-ask"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            start();
          }
        }}
        placeholder="Ask about a reaction, a property, or what to run next…"
        className="w-full resize-none bg-transparent text-sm outline-none placeholder:text-ink-subtle"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {projectsOn && active.length > 0 ? (
          <label className="flex items-center gap-1.5 text-xs text-ink-muted">
            <FolderOpen aria-hidden className="size-3.5" />
            <span className="sr-only">File under project</span>
            <select
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              className="focus-ring rounded-md border border-border-subtle bg-surface px-1.5 py-1 text-xs"
            >
              <option value="">No project</option>
              {active.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span />
        )}
        <Button type="submit" size="sm">
          Start
          <ArrowRight aria-hidden />
        </Button>
      </div>
    </form>
  );
}

function SideList({
  title,
  icon,
  children,
  empty,
}: {
  title: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  empty: string | null;
}): React.JSX.Element {
  return (
    <section aria-label={title} className="mb-5">
      <h3 className="mb-1 flex items-center gap-2 px-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
        <span aria-hidden className="[&_svg]:size-3.5">
          {icon}
        </span>
        {title}
      </h3>
      {empty ? <p className="px-1 text-sm text-ink-muted">{empty}</p> : children}
    </section>
  );
}

export function Overview(): React.JSX.Element {
  const { model, totals, source, asked, snapshot, account, stale } = useBoard();
  const decision = useBoardDecision();
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const enabled = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  const [filter, setFilter] = useState<RowFilter>('all');
  const [text, setText] = useState('');
  const [open, setOpen] = useState<Record<string, boolean>>({});

  // A primitive-keyed read, so a token flush that changes nothing here renders nothing.
  const key = useChatStore((s) => JSON.stringify(overviewRows(s, enabled ? projects : null)));
  const rows = useMemo(() => JSON.parse(key) as OverviewRow[], [key]);
  const counts = useMemo(() => countRows(rows), [rows]);
  const shown = useMemo(() => filterRows(rows, filter, text), [rows, filter, text]);
  const groups = useMemo(
    () => groupRows(shown, enabled ? projects : null),
    [shown, enabled, projects],
  );

  const running = model.cards.flatMap((c) => c.lanes.running);
  const finished = [...model.away, ...model.cards.flatMap((c) => c.lanes.finished)].slice(0, 5);
  const shared = rows.filter((r) => r.shared).slice(0, 5);

  const summary = [
    totals.needs > 0 && `${totals.needs} ${totals.needs === 1 ? 'needs' : 'need'} you`,
    totals.running > 0 && `${totals.running} running`,
    totals.fresh > 0 && `${totals.fresh} new`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-wide px-4 py-8">
        <h2 className="mb-1 text-2xl font-semibold tracking-tight">Overview</h2>
        <p className="mb-1 text-base text-ink">{greeting(new Date(), account)}</p>
        {stale && (
          <p className="mb-1 inline-flex items-center gap-1 text-xs text-warn-ink">
            <TriangleAlert aria-hidden className="size-3.5" />
            last known
            <span className="sr-only-live">{STALE}</span>
          </p>
        )}
        <p className="mb-1 text-sm text-ink-muted" aria-live="off">
          {summary || 'Nothing is waiting on you.'}
        </p>
        <p className="mb-6 text-xs text-ink-subtle">
          {asked || snapshot ? source : <Loading size="xs">Checking your other devices…</Loading>}
        </p>

        <AskBox />
        {decision.dialog}

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="min-w-0">
            <Strip
              title="Waiting for you"
              icon={<CircleHelp className="text-warn" />}
              tone="border-warn/40 bg-warn-soft/40"
              items={model.needs}
              showWhen={false}
              onDecide={decision.open}
            />

            <section aria-label="Conversations">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Conversations
                  <Badge tone="neutral" className="ml-2 px-1 py-0 text-2xs">
                    {counts.all}
                  </Badge>
                </h3>
                <input
                  type="search"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  aria-label="Filter conversations by title or project"
                  placeholder="Filter…"
                  className="focus-ring w-44 rounded-md border border-border-subtle bg-surface-raised px-2 py-1 text-sm"
                />
              </div>
              <Chips value={filter} counts={counts} onChange={setFilter} />
              <p className="mt-2 mb-3 text-xs text-ink-subtle">
                {filter === 'archived'
                  ? 'Only conversations of archived projects this browser has already loaded are listed.'
                  : 'Counts cover the conversations this browser has loaded; older ones appear as the sidebar loads more.'}
              </p>

              {groups.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border-strong p-5 text-sm text-ink-muted">
                  {rows.length === 0
                    ? 'No conversations yet. Ask a question above to start one.'
                    : 'No conversation matches.'}
                </p>
              ) : (
                groups.map((group) => {
                  const all = open[group.key] === true;
                  const list = all ? group.rows : group.rows.slice(0, GROUP_SHOWN);
                  return (
                    <div key={group.key} className="mb-4">
                      <h4 className="flex items-center gap-2 px-1 py-1 text-xs font-semibold text-ink-muted">
                        {group.project && (
                          <ProjectMonogram name={group.project.name} color={group.project.color} />
                        )}
                        {group.name}
                        {group.project?.archived && (
                          <Badge tone="neutral" className="px-1 py-0 text-2xs">
                            Archived
                          </Badge>
                        )}
                        <span className="font-normal text-ink-subtle">{group.rows.length}</span>
                      </h4>
                      <ul aria-label={group.name}>
                        {list.map((row) => (
                          <SessionRow key={row.id} row={row} />
                        ))}
                      </ul>
                      {group.rows.length > GROUP_SHOWN && (
                        <Button
                          variant="ghost"
                          size="xs"
                          className="ml-1"
                          onClick={() => setOpen((v) => ({ ...v, [group.key]: !all }))}
                        >
                          {all ? 'Show fewer' : `Show ${group.rows.length - GROUP_SHOWN} more`}
                        </Button>
                      )}
                    </div>
                  );
                })
              )}
            </section>
          </div>

          <aside aria-label="Running, finished and shared" className="min-w-0">
            <SideList
              title="Running"
              icon={<Loader />}
              empty={running.length === 0 ? 'Nothing is running.' : null}
            >
              <ul>
                {running.slice(0, 5).map((item) => (
                  <ItemRow key={item.id} item={item} showProject />
                ))}
              </ul>
              {running.length > 0 && (
                <Link
                  to="/jobs"
                  className="mt-1 inline-flex items-center gap-1 px-1 text-xs text-ink-muted underline underline-offset-2 hover:text-ink"
                >
                  Open the durable runs
                </Link>
              )}
            </SideList>
            <SideList
              title="Recently finished"
              icon={<CircleCheck />}
              empty={finished.length === 0 ? 'Nothing finished today.' : null}
            >
              <ul>
                {finished.map((item) => (
                  <ItemRow key={item.id} item={item} showProject showWhen />
                ))}
              </ul>
            </SideList>
            <SideList
              title="Shared with me"
              icon={<Users />}
              empty={shared.length === 0 ? 'Nobody has shared a conversation with you.' : null}
            >
              <ul>
                {shared.map((row) => (
                  <SessionRow key={row.id} row={row} />
                ))}
              </ul>
            </SideList>
          </aside>
        </div>
      </div>
    </div>
  );
}
