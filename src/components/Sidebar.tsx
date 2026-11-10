/**
 * Conversation list: the server's sessions (`GET /sessions`) merged with the local list, so
 * conversations from another device appear; a local title wins. Rows carry their status
 * (`StatusGlyph`, a live line); what needs the person is pinned above the rest; with projects
 * (`api/projects.ts`) the list is grouped by project. The panel body is shared by the persistent
 * column (>= lg) and the mobile Sheet, so navigation is always reachable.
 */

import { focusSoon } from '../lib/focus.ts';
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  Activity,
  LayoutDashboard,
  BookOpen,
  ChevronDown,
  ChevronRight,
  FileCheck2,
  FlaskConical,
  GitBranch,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Server,
  Eye,
  Shapes,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import {
  api,
  type SessionPage,
  type SessionSummary,
  type SharedSessionSummary,
} from '../api/client.ts';
import { ApiError } from '../api/errors.ts';
import { useAuth } from '../auth/AuthContext.tsx';
import { keys, useApiInfiniteQuery, useApiQuery } from '../api/queryClient.ts';
import { sharedSessionsQuery } from '../api/queries.ts';
import type { AuthProvider } from '../auth/types.ts';
import { resetWithHistory, useChatStore, newConversation } from '../state/chatStore.ts';
import type { Conversation } from '../state/types.ts';
import { announceStatus } from '../state/announce.ts';
import { openSwitcher } from '../state/switcherEvents.ts';
import { modKey } from '../hooks/useShortcuts.ts';
import { ProjectMonogram } from '@/components/chem/ProjectDot';
import { useKnownJobs, useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
import { relativeTime } from '../lib/format.ts';
import { logger } from '../lib/logger.ts';
import { leaveConversation } from './MembersPanel.tsx';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/chem/ConfirmDialog';
import { StatusDot } from '@/components/chem/StatusDot';
import { InlineCard, useCanDecideInline } from './InlineCard.tsx';
import { StatusGlyph, STATE_LABEL } from '@/components/chem/StatusGlyph';
import { LiveLine } from './LiveLine.tsx';
import { useConversationStatus } from '../hooks/useConversationStatus.ts';
import {
  applyPlacements,
  createInCurrentProject,
  loadProjects,
  projectsEnabled,
  useProjects,
} from '../state/projects.ts';
import {
  SHARED,
  parseSidebarLayout,
  sidebarLayoutKey,
  type SidebarGroup,
} from '../state/sidebarLayout.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { projectIdOf } from '../api/projects.ts';
import { resultHeadline } from '../state/notifyEvents.ts';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * The service's title for a conversation it lists and this browser already holds (it was renamed
 * on another device, or named by the service after the first answer). A title the person set here
 * stays: it is theirs until the service takes it. Only a conversation that came from the service
 * is read; one made here is titled by its first question.
 */
export function takeServerTitles(
  remote: readonly { session_id: string; title?: string | null }[],
): void {
  const titles = new Map<string, string>();
  for (const row of remote) {
    const title = row.title?.trim();
    if (title) titles.set(row.session_id, title);
  }
  if (titles.size === 0) return;
  useChatStore.setState((s) => {
    let conversations: typeof s.conversations | null = null;
    for (const c of Object.values(s.conversations)) {
      const title = c.sessionId ? titles.get(c.sessionId) : undefined;
      if (!title || c.sessionOrigin !== 'server' || c.customTitle || c.title === title) continue;
      // `updatedAt` stays: it is the cross-tab merge's clock for content, and this is not an edit.
      conversations ??= { ...s.conversations };
      conversations[c.id] = { ...c, title };
    }
    return conversations ? { conversations } : {};
  });
}

/**
 * Fold one page of the service's sessions into the local list (first read and "Load more"). Returns
 * how many were added.
 */
function adoptSessions(remote: SessionSummary[]): number {
  // Which of these a turn is running in right now (somewhere), before the first snapshot says.
  useKnownJobs.getState().seedFromListing(remote);
  takeServerTitles(remote);
  const state = useChatStore.getState();
  const known = new Set(
    Object.values(state.conversations)
      .map((c) => c.sessionId)
      .filter(Boolean),
  );
  const additions = remote.filter((s) => !known.has(s.session_id));
  if (additions.length === 0) return 0;

  useChatStore.setState((s) => {
    const next = { ...s.conversations };
    const ids: string[] = [];
    for (const summary of additions) {
      const created = summary.created_at ? Date.parse(summary.created_at) : Date.now();
      // The service's title (from the first user message); the placeholder is the fallback for
      // older services and sessions nobody has spoken in.
      const named = summary.title?.trim();
      // Sort by last activity (`updated_at`), not by when the session started.
      const touched = summary.updated_at ? Date.parse(summary.updated_at) : created;
      const conversation = {
        ...newConversation(),
        sessionId: summary.session_id,
        title: named || 'Earlier conversation',
        createdAt: created,
        // Was left at Date.now() from newConversation(), so every conversation restored
        // from the server read "just now" — the one thing a timestamp exists to deny.
        updatedAt: Number.isNaN(touched) ? created : touched,
        // The sort key and the read marker start at the service's last activity, so a restored
        // list keeps the service's order and shows nothing as unread.
        lastActivityAt: Number.isNaN(touched) ? created : touched,
        lastViewedAt: Number.isNaN(touched) ? created : touched,
        // The backend has a transcript for this one, so the rehydrate effect should read it.
        sessionOrigin: 'server' as const,
        // Where this person filed it, when the service says: only a row that carries the key says
        // anything (an older service's does not), and `null` is "no project".
        ...(projectIdOf(summary) ? { projectId: projectIdOf(summary) } : {}),
      };
      next[conversation.id] = conversation;
      ids.push(conversation.id);
    }
    return { conversations: next, order: [...s.order, ...ids] };
  });
  return additions.length;
}

/**
 * Fold `GET /sessions/shared` into the local list, marked as somebody else's (`membership`), which
 * files the row under "Shared with me" and hides Branch and Delete. A session already held is
 * marked, not duplicated.
 */
export function adoptShared(remote: SharedSessionSummary[]): void {
  useKnownJobs.getState().seedFromListing(remote);
  takeServerTitles(remote);
  applyPlacements(remote);
  const state = useChatStore.getState();
  const bySession = new Map(
    Object.values(state.conversations)
      .filter((c) => c.sessionId)
      .map((c) => [c.sessionId, c.id] as const),
  );
  const additions: Conversation[] = [];
  for (const summary of remote) {
    const membership = { owner: summary.owner ?? null };
    const known = bySession.get(summary.session_id);
    if (known) {
      state.setMembership(known, membership);
      continue;
    }
    const added = Date.parse(summary.added_at);
    const at = Number.isNaN(added) ? Date.now() : added;
    additions.push({
      ...newConversation(),
      sessionId: summary.session_id,
      title: summary.title?.trim() || 'Shared conversation',
      createdAt: at,
      updatedAt: at,
      lastActivityAt: at,
      lastViewedAt: at,
      sessionOrigin: 'server',
      membership,
      // This person's own filing of it, which a member may hold for a conversation they do not own.
      ...(projectIdOf(summary) ? { projectId: projectIdOf(summary) } : {}),
    });
  }
  if (additions.length === 0) return;
  useChatStore.setState((s) => ({
    conversations: {
      ...s.conversations,
      ...Object.fromEntries(additions.map((c) => [c.id, c])),
    },
    order: [...s.order, ...additions.map((c) => c.id)],
  }));
}

/**
 * Adopt conversations others let this person into, once per mount; an older service yields none.
 */
function useSharedSessions(): void {
  const { auth, ready } = useAuth();
  const { data } = useApiQuery<SharedSessionSummary[], ApiError>({
    ...sharedSessionsQuery(auth),
    enabled: ready,
  });
  useEffect(() => {
    // Same reading as the plan inbox: a listing that is not a list is nothing shared.
    if (Array.isArray(data)) adoptShared(data);
  }, [data]);
}

/** How many projects have their own first page read (`GET /sessions?project=`), most pressing first. */
const PROJECT_PREFETCH = 12;
const projectPagesRead = new Set<string>();
resetWithHistory(() => projectPagesRead.clear());

/**
 * Pull server-side sessions, paged by `X-Next-Cursor` (the service caps a listing at
 * `service_max_listed_sessions`). The first page loads on mount; more on request.
 */
function useServerSessions(): {
  health: 'idle' | 'degraded';
  more: (() => void) | null;
  loadingMore: boolean;
  /** How the last *next-page* fetch failed, when one did — see `moreFailed` below. */
  moreFailed: 'retry' | 'final' | null;
} {
  const { auth, ready } = useAuth();
  const projectsOn = useProjects(projectsEnabled);
  /**
   * The listing as pages; `getNextPageParam` reads the cursor. Disabled until auth resolves (the
   * placeholder provider throws).
   */
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage, isFetchNextPageError } =
    useApiInfiniteQuery<SessionPage, ApiError, string>({
      queryKey: keys.sessions,
      queryFn: ({ pageParam }) => api.pageSessions(auth, pageParam || undefined),
      initialPageParam: '',
      getNextPageParam: (page) => page.next || undefined,
      enabled: ready,
    });

  /** Adopt each page as it arrives; idempotent. */
  const pages = data?.pages;
  useEffect(() => {
    if (!pages) return;
    for (const page of pages) {
      adoptSessions(page.sessions);
      applyPlacements(page.sessions);
    }
    // Placements are read only once the service has said it has projects, so a list that arrived
    // first is read again then.
  }, [pages, projectsOn]);

  // A project's conversations older than the pages loaded are not in the plain listing, so each
  // project's own first page is read once (a deleted or foreign project is a 404: nothing to add).
  const projectList = useProjects((s) => s.projects);
  const projectIds = useMemo(
    () =>
      projectList
        .filter((p) => !p.archived)
        .slice(0, PROJECT_PREFETCH)
        .map((p) => p.id),
    [projectList],
  );
  useEffect(() => {
    if (!ready || !projectsOn) return;
    for (const id of projectIds) {
      if (projectPagesRead.has(id)) continue;
      projectPagesRead.add(id);
      api
        .pageSessions(auth, undefined, id)
        .then((page) => {
          adoptSessions(page.sessions);
          applyPlacements(page.sessions);
        })
        .catch(() => projectPagesRead.delete(id));
    }
  }, [auth, ready, projectsOn, projectIds]);

  // Note when the listing failed (missing route vs refused token look identical otherwise); clears
  // on the next success.
  useEffect(() => {
    if (!error) return;
    logger.warn('sessions.list_failed', {
      kind: error instanceof ApiError ? error.kind : 'unknown',
      ...(error instanceof ApiError && error.status ? { status: error.status } : {}),
    });
  }, [error]);

  /**
   * How the last next-page fetch failed, if it did. `hasNextPage` does not reflect a failed fetch.
   * A non-retryable `ApiError` (e.g. 422 bad cursor) is final and removes the control; a retryable
   * one keeps it. Non-`ApiError` failures count as final.
   */
  const moreFailed: 'retry' | 'final' | null = !isFetchNextPageError
    ? null
    : error instanceof ApiError && error.retryable
      ? 'retry'
      : 'final';

  return {
    // Degraded only when no server page arrived at all.
    health: error && !pages?.length ? 'degraded' : 'idle',
    // Hidden after a final failure; kept after a transient one (pressing again refetches the failed
    // page).
    more: hasNextPage && moreFailed !== 'final' ? () => void fetchNextPage() : null,
    loadingMore: isFetchingNextPage,
    moreFailed,
  };
}

/**
 * Remove a conversation on the service, then locally. On failure it is reported and kept, so the
 * chemist is never told it is gone when it is not.
 */
async function deleteConversation(id: string, auth: AuthProvider): Promise<void> {
  const sessionId = useChatStore.getState().conversations[id]?.sessionId;
  if (sessionId) {
    try {
      await api.deleteSession(sessionId, auth);
    } catch (err) {
      logger.warn('session.delete_failed', {
        kind: err instanceof ApiError ? err.kind : 'unknown',
      });
      // A member cannot delete a shared conversation (403): final, and the message says who can.
      const forbidden = err instanceof ApiError && err.kind === 'forbidden';
      // The account's, not the conversation's: it may not be the one on screen, and a banner
      // nobody can see would say nothing at all.
      useChatStore.getState().setBanner({
        kind: 'warn',
        text: forbidden
          ? 'Only this conversation’s owner can delete it — it holds other people’s messages too. You can leave it instead.'
          : err instanceof Error
            ? `This conversation was not deleted on the server: ${err.message}`
            : 'This conversation was not deleted on the server.',
        ...(forbidden ? {} : { action: 'retry' as const }),
      });
      return;
    }
  }
  useChatStore.getState().deleteConversation(id);
}

/**
 * Fork onto a new session and open it locally with the parent's messages; `sessionOrigin: 'server'`
 * lets the transcript rehydrate reconcile.
 */
async function forkConversation(
  id: string,
  auth: AuthProvider,
  // `react-router`'s own `navigate` returns a promise, so a `void` parameter type would make every
  // call site a `no-misused-promises` error rather than this one declaration.
  navigate: (to: string) => void | Promise<void>,
): Promise<void> {
  const parent = useChatStore.getState().conversations[id];
  if (!parent?.sessionId) return;
  try {
    const { session_id } = await api.forkSession(parent.sessionId, auth);
    const branch = useChatStore.getState().adoptFork(id, session_id);
    if (branch) void navigate(`/c/${branch}`);
  } catch (err) {
    // 409 (a turn in flight) and 501 (no durable store) are both facts about *now*, and both are
    // recoverable by the reader — one by waiting, one by not asking again. A banner says which.
    useChatStore.getState().setBanner({
      kind: 'warn',
      text:
        err instanceof ApiError && err.kind === 'forbidden'
          ? 'Only this conversation’s owner can branch it — a branch would copy other people’s messages into a conversation only you own.'
          : err instanceof ApiError && err.status === 409
            ? 'This conversation has a turn running. A branch cannot be taken until it finishes.'
            : err instanceof ApiError && err.status === 501
              ? 'This deployment does not keep conversations on the server, so there is nothing to branch.'
              : err instanceof Error
                ? `This conversation was not branched: ${err.message}`
                : 'This conversation was not branched.',
    });
  }
}

/** What the row's title is drawn in: news and questions are bold, the rest as before. */
const LOUD = new Set(['unread', 'needs_you', 'failed']);

export const CONVERSATION_DRAG_TYPE = 'application/x-chemclaw-conversation';

/**
 * Which row is the list's one tab stop. Arrow keys move it; Tab enters the list at that row (and
 * its actions) and leaves it at the next Tab, instead of stopping twice at every row. `null`
 * outside a list: every row is then reachable by Tab, as a plain button is.
 */
const RovingRow = createContext<{ current: string | null; set: (id: string) => void } | null>(null);

export function ConversationRow({
  id,
  active,
  onSelect,
  showProject = false,
  decidable = false,
}: {
  id: string;
  active: boolean;
  onSelect: () => void;
  /** Name the project on the row: for the strip, which lifts rows out of their project's group. */
  showProject?: boolean;
  /** Offer to decide or answer from the row (the "Needs you" strip). */
  decidable?: boolean;
}): React.JSX.Element | null {
  // Primitives only, so a token flush in this conversation does not render its row.
  const exists = useChatStore((s) => Boolean(s.conversations[id]));
  const title = useChatStore((s) => s.conversations[id]?.title ?? '');
  const contextLost = useChatStore((s) => s.conversations[id]?.contextLost ?? false);
  const member = useChatStore((s) => Boolean(s.conversations[id]?.membership));
  const owner = useChatStore((s) => s.conversations[id]?.membership?.owner ?? '');
  // While a turn runs the status line is the story; the clock for an idle row is read at rest.
  const touched = useChatStore((s) => (s.turns[id] ? 0 : (s.conversations[id]?.updatedAt ?? 0)));
  const status = useConversationStatus(id);
  // What came out, for a row that holds news; empty (and free) for every other.
  const headline = useChatStore((s) => {
    const conv = s.conversations[id];
    return status.state === 'unread' && conv ? resultHeadline(conv, s.jobFeed) : '';
  });
  const enabled = useProjects(projectsEnabled);
  const projectId = useChatStore((s) => s.conversations[id]?.projectId ?? null);
  const project = useProjects((s) =>
    showProject && projectId
      ? s.projects.find((p) => p.id === projectId && !p.archived)
      : undefined,
  );
  const roving = useContext(RovingRow);
  const tabStop = roving === null || roving.current === id;
  const { auth } = useAuth();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const expandRef = useRef<HTMLButtonElement>(null);
  const canDecide = useCanDecideInline(id) && decidable;
  // "Rename" was chosen. The field opens when the menu has finished closing, because the menu
  // gives focus back to its button as it closes and would pull it out of the field.
  const openingRename = useRef(false);
  if (!exists) return null;

  return (
    <li
      className="group/row relative"
      draggable={enabled && !renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(CONVERSATION_DRAG_TYPE, id);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {renaming ? (
        <RenameField
          initial={title}
          onDone={(next, byKey) => {
            setRenaming(false);
            // Enter or Escape ends the edit where the person is typing: the focus goes to the
            // row's actions, not to the page.
            if (byKey) focusSoon(`[data-row-actions="${id}"]`);
            if (next !== null) {
              void import('../state/projectEdits.ts').then((m) =>
                m.renameConversation(auth, id, next),
              );
            }
          }}
        />
      ) : (
        <button
          type="button"
          data-row-main=""
          tabIndex={tabStop ? 0 : -1}
          onClick={onSelect}
          onFocus={() => roving?.set(id)}
          onKeyDown={(e) => {
            // The context-menu key and Shift+F10 open the row's actions from the row itself.
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault();
              setMenuOpen(true);
            }
          }}
          // `aria-current` marks the active row for assistive tech.
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex w-full items-start gap-2 rounded-lg px-2.5 py-2 pr-9 text-left transition-colors',
            'focus-ring',
            active ? 'bg-surface-raised shadow-2xs' : 'hover:bg-surface-raised/60',
          )}
        >
          <StatusGlyph
            state={status.state}
            runningJobs={status.runningJobs}
            spoken={false}
            className="mt-0.5"
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              {contextLost && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <TriangleAlert aria-hidden className="size-3 shrink-0 text-warn" />
                      <span className="sr-only-live">Server session was replaced.</span>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>Server session was replaced</TooltipContent>
                </Tooltip>
              )}
              <span
                title={title}
                className={cn(
                  'line-clamp-2 min-w-0 text-sm break-words',
                  LOUD.has(status.state) && 'font-semibold',
                )}
              >
                {title}
              </span>
              {project && (
                <ProjectMonogram name={project.name} color={project.color} className="ml-auto" />
              )}
              {/* After the title, so the row's name starts with it. */}
              <span className="sr-only-live">{STATE_LABEL[status.state]}</span>
            </span>
            {/* A wait in line is a sentence ("Waiting for a free slot on the server"): two lines, not
                cut at "on the serv…". Every other status is short and stays on one. */}
            <span
              className={`mt-0.5 block text-2xs text-ink-subtle ${status.state === 'in_line' ? 'line-clamp-2 break-words' : 'truncate'}`}
            >
              {project && <span className="text-ink-muted">{project.name} · </span>}
              <LiveLine
                status={status}
                fallback={`${touched ? relativeTime(touched) : ''}${owner ? ` · from ${owner}` : ''}`}
              />
            </span>
            {headline && (
              <span className="mt-0.5 block truncate text-xs text-ink-muted">{headline}</span>
            )}
          </span>
        </button>
      )}

      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Actions for ${title}`}
            data-row-actions={id}
            tabIndex={tabStop ? 0 : -1}
            className={cn(
              'tap-target absolute top-1.5 right-1.5 opacity-0 transition-opacity',
              // Never only on hover: a touch screen has none, and a keyboard reaches it by focus.
              'group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100',
              'pointer-coarse:opacity-100 data-[state=open]:opacity-100',
            )}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            if (!openingRename.current) return;
            openingRename.current = false;
            // Focus goes to the name field, not back to the button.
            e.preventDefault();
            setRenaming(true);
          }}
        >
          {!member && (
            <DropdownMenuItem
              onSelect={() => {
                openingRename.current = true;
              }}
            >
              <Pencil />
              Rename
            </DropdownMenuItem>
          )}
          {enabled && (
            <Suspense fallback={null}>
              <MoveMenu id={id} />
            </Suspense>
          )}
          {/* Somebody else's conversation: Branch and Delete are the owner's (the service refuses a member), so a member is offered Leave. */}
          {member && (
            <ConfirmDialog
              trigger={
                <DropdownMenuItem tone="danger" onSelect={(e) => e.preventDefault()}>
                  <LogOut />
                  Leave conversation
                </DropdownMenuItem>
              }
              title="Leave this conversation?"
              description="You will no longer be able to read it or send into it. Only its owner can add you back."
              confirmLabel="Leave"
              variant="destructive"
              onConfirm={() => void leaveConversation(id, auth)}
            />
          )}
          {!member && <OwnerActions id={id} auth={auth} navigate={navigate} />}
        </DropdownMenuContent>
      </DropdownMenu>
      {canDecide && (
        <div className="px-2.5 pb-1.5">
          <button
            ref={expandRef}
            type="button"
            tabIndex={tabStop ? 0 : -1}
            aria-expanded={expanded}
            aria-controls={`decide-${id}`}
            onFocus={() => roving?.set(id)}
            onClick={() => {
              setExpanded((v) => !v);
              if (expanded) expandRef.current?.focus();
            }}
            className="focus-ring tap-target rounded px-1 text-2xs font-medium text-ink-muted underline underline-offset-2 hover:text-ink"
          >
            {expanded ? 'Collapse' : 'Expand to decide'}
            <span className="sr-only-live">{` ${title}`}</span>
          </button>
          {expanded && (
            <div id={`decide-${id}`} className="mt-1.5">
              <InlineCard conversationId={id} />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** The name field a row turns into: Enter keeps, Escape or leaving it unchanged does not. */
export function RenameField({
  initial,
  label = 'Conversation name',
  onDone,
}: {
  initial: string;
  label?: string;
  /** `byKey`: the edit ended with Enter or Escape, not by the field losing focus. */
  onDone: (next: string | null, byKey: boolean) => void;
}): React.JSX.Element {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (next: string | null, byKey = false): void => {
    if (done.current) return;
    done.current = true;
    onDone(next, byKey);
  };
  return (
    <input
      ref={ref}
      defaultValue={initial}
      aria-label={label}
      maxLength={120}
      className="focus-ring w-full rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm"
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(e.currentTarget.value, true);
        if (e.key === 'Escape') {
          e.stopPropagation();
          finish(null, true);
        }
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/** Branch and Delete — the acts that are the conversation owner's alone. */
function OwnerActions({
  id,
  auth,
  navigate,
}: {
  id: string;
  auth: AuthProvider;
  navigate: (to: string) => void | Promise<void>;
}): React.JSX.Element {
  return (
    <>
      {/* Delete removes the conversation on the service, behind a confirmation. `onSelect` is
          prevented so the menu does not unmount the dialog it opens. */}
      {/* Branch keeps both conversations: the service copies the whole thread (refusing
          mid-turn) under a new id. */}
      <DropdownMenuItem
        onSelect={() => {
          // A statement body so the promise is not returned; `forkConversation` reports its own
          // failures.
          void forkConversation(id, auth, navigate);
        }}
      >
        <GitBranch />
        Branch this conversation
      </DropdownMenuItem>
      <ConfirmDialog
        trigger={
          <DropdownMenuItem tone="danger" onSelect={(e) => e.preventDefault()}>
            <Trash2 />
            Delete conversation
          </DropdownMenuItem>
        }
        title="Delete this conversation?"
        description="It is removed from this browser and from the server — the transcript, its attachments and everything keyed by it. This cannot be undone."
        confirmLabel="Delete it"
        variant="destructive"
        onConfirm={() => void deleteConversation(id, auth)}
      />
    </>
  );
}

/** The panel body, shared by the persistent column and the mobile Sheet. */
/** A footer link that reports where it leads and whether you are already there. */
function SidebarLink({
  to,
  icon,
  children,
  onNavigate,
  count = 0,
  countLabel = 'waiting on you',
}: {
  to: string;
  icon: React.ReactNode;
  children: React.ReactNode;
  onNavigate?: () => void;
  /** How many things are waiting behind this link. `0` renders nothing at all — an empty badge
   *  reads as a broken one, and "nothing is waiting" is the state this app is in almost always. */
  count?: number;
  /** What the count counts, said with it; the badge's tone follows (running work is not an alarm). */
  countLabel?: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const location = useLocation();
  const current = location.pathname === to;
  return (
    <Button
      variant="ghost"
      size="sm"
      // `aria-current` rather than a colour alone: "you are on this page" is information, and the
      // conversation rows above already carry it for exactly the same reason.
      aria-current={current ? 'page' : undefined}
      className={cn('w-full justify-start', current && 'bg-surface-sunken')}
      onClick={() => {
        void navigate(to);
        onNavigate?.();
      }}
    >
      <span aria-hidden className="[&>svg]:size-4">
        {icon}
      </span>
      {children}
      {count > 0 && (
        // The count is in the accessible name, so it is announced with what it counts.
        <Badge
          tone={countLabel === 'running' ? 'brand' : 'warn'}
          className="ml-auto"
          aria-label={`${count} ${countLabel}`}
        >
          {count}
        </Badge>
      )}
    </Button>
  );
}

const MoveMenu = lazy(() => import('./SidebarProjects.tsx').then((m) => ({ default: m.MoveMenu })));

const ProjectGroups = lazy(() =>
  import('./SidebarProjects.tsx').then((m) => ({ default: m.ProjectGroups })),
);

/**
 * Without projects the list is what it always was: the person's conversations, then a "Shared with
 * me" heading. Also the placeholder while the project groups load.
 */
function FlatGroups({
  groups,
  activeId,
  onOpen,
}: {
  groups: SidebarGroup[];
  activeId: string | null;
  onOpen: (id: string) => void;
}): React.JSX.Element {
  const own = groups.filter((g) => g.key !== SHARED).flatMap((g) => g.ids);
  const shared = groups.find((g) => g.key === SHARED)?.ids ?? [];
  return (
    <>
      <ul className="space-y-1">
        {own.map((id) => (
          <ConversationRow key={id} id={id} active={id === activeId} onSelect={() => onOpen(id)} />
        ))}
      </ul>
      {/* A heading within the one "Conversations" navigation, not a second landmark. */}
      {shared.length > 0 && (
        <>
          <h2 className="px-2.5 pt-4 pb-1 text-2xs font-semibold tracking-wide text-ink-subtle uppercase">
            Shared with me
          </h2>
          <ul aria-label="Shared with me" className="space-y-1">
            {shared.map((id) => (
              <ConversationRow
                key={id}
                id={id}
                active={id === activeId}
                onSelect={() => onOpen(id)}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** The views behind "More": each outlives a conversation, and each has a way in that is not one. */
const MORE_VIEWS: { to: string; label: string; icon: React.ReactNode }[] = [
  { to: '/review', label: 'Review queue', icon: <FileCheck2 /> },
  { to: '/protocols', label: 'Experiment protocols', icon: <FlaskConical /> },
  { to: '/artefacts', label: 'My artefacts', icon: <Shapes /> },
  { to: '/jobs', label: 'Calculations', icon: <Server /> },
  { to: '/watches', label: 'Watches', icon: <Eye /> },
  { to: '/skills', label: 'Skills', icon: <BookOpen /> },
];

/**
 * The secondary views in one disclosure. Folded it still shows what is waiting on the person (the
 * review count), and it opens by itself when one of its views is the page, so the current view is
 * never hidden behind it.
 */
function MoreViews({
  awaiting,
  onNavigate,
}: {
  awaiting: number;
  onNavigate?: () => void;
}): React.JSX.Element {
  const { pathname } = useLocation();
  const within = MORE_VIEWS.some((v) => pathname === v.to || pathname.startsWith(`${v.to}/`));
  const [opened, setOpened] = useState(within);
  const id = useId();
  // Arriving on one of its views opens it, adjusted while rendering rather than in an effect.
  const [wasWithin, setWasWithin] = useState(within);
  if (within !== wasWithin) {
    setWasWithin(within);
    if (within) setOpened(true);
  }
  const Chevron = opened ? ChevronDown : ChevronRight;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start"
        aria-expanded={opened}
        aria-controls={id}
        onClick={() => setOpened((v) => !v)}
      >
        <Chevron aria-hidden />
        More
        {!opened && awaiting > 0 && (
          <Badge tone="warn" className="ml-auto" aria-label={`${awaiting} waiting on you`}>
            {awaiting}
          </Badge>
        )}
      </Button>
      {opened && (
        <div id={id} className="flex max-h-[7.5rem] flex-col gap-1 overflow-y-auto pl-2">
          {MORE_VIEWS.map((view) => (
            <SidebarLink
              key={view.to}
              to={view.to}
              icon={view.icon}
              onNavigate={onNavigate}
              count={view.to === '/review' ? awaiting : 0}
            >
              {view.label}
            </SidebarLink>
          ))}
        </div>
      )}
    </>
  );
}

/** Set once a service has answered with projects, so the next load fetches the groups early. */
const PROJECTS_SEEN_KEY = 'chemclaw3.projects-seen';

function projectsSeenBefore(): boolean {
  try {
    return localStorage.getItem(PROJECTS_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Ask the service for projects once, and again when the tab returns after a failed read. */
function useProjectsLoaded(): void {
  const { auth, ready } = useAuth();
  const enabled = useProjects((s) => projectsEnabled(s));
  useEffect(() => {
    if (!enabled) return;
    try {
      localStorage.setItem(PROJECTS_SEEN_KEY, '1');
    } catch {
      // Without storage the groups are fetched when they are first drawn.
    }
  }, [enabled]);
  useEffect(() => {
    if (!ready) return;
    // The groups' chunk travels with the projects request when this service had projects before,
    // so the list does not draw flat and then re-sort when the chunk arrives.
    if (projectsSeenBefore()) void import('./SidebarProjects.tsx').catch(() => undefined);
    void loadProjects(auth);
    const onVisible = (): void => {
      if (!document.hidden && useProjects.getState().status === 'failed') void loadProjects(auth);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [auth, ready]);
}

export function SidebarBody({ onNavigate }: { onNavigate?: () => void }): React.JSX.Element {
  const navigate = useNavigate();
  const activeId = useChatStore((s) => s.activeId);
  // Reads the top bar's health probe; it starts none of its own.
  const serviceDown =
    useApiQuery({ queryKey: keys.health, queryFn: () => Promise.resolve(true), enabled: false })
      .data === false;
  const { health: degraded, more: loadMoreSessions, loadingMore, moreFailed } = useServerSessions();
  // Either this tab or the leader tab hit the stream cap; followers only see the latter.
  const throttled = useChatStore((s) => s.jobStreamsThrottled || s.jobStreamsThrottledElsewhere);
  const streamsFailing = useChatStore((s) => s.jobStreamsFailing.length > 0);
  // A number, not the list: zustand compares with `Object.is`, so subscribing to the array itself
  // would re-render this whole panel on every `syncAwaiting` that changed nothing.
  const awaiting = useChatStore((s) => s.awaiting.length);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();

  // One string for the whole arrangement (strip, groups, counts), so a token flush that changes
  // none of it renders nothing; each row subscribes to its own conversation.
  const visibleTab = useDocumentVisible();
  const enabled = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  // The layout counts runs the activity snapshot reports, which the chat store cannot signal.
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const layoutKey = useChatStore((s) =>
    sidebarLayoutKey(s, needle, visibleTab, enabled ? projects : null),
  );
  const layout = useMemo(() => parseSidebarLayout(layoutKey), [layoutKey]);
  useSharedSessions();
  useProjectsLoaded();

  // The list's one tab stop (`RovingRow`): the row last focused, else the open conversation, else
  // the first. A row that is no longer listed hands the stop back.
  const listed = useMemo(
    () => new Set([...layout.strip, ...layout.groups.flatMap((g) => g.ids)]),
    [layout],
  );
  const [stop, setStop] = useState<string | null>(null);
  const first = layout.strip[0] ?? layout.groups.find((g) => g.ids.length > 0)?.ids[0] ?? null;
  const tabStopId =
    stop && listed.has(stop) ? stop : activeId && listed.has(activeId) ? activeId : first;
  const roving = useMemo(() => ({ current: tabStopId, set: setStop }), [tabStopId]);
  const listRef = useRef<HTMLElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const measureScroll = (): void => {
    const el = listRef.current;
    if (el) setMoreBelow(el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  };
  // Re-measured when the list grows or the window changes, not only on scroll.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measureScroll);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    measureScroll();
    return () => observer.disconnect();
    // `layoutKey` re-subscribes the children, which come and go with the groups.
  }, [layoutKey]);
  const onListKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
    const target = e.target;
    if (!(target instanceof HTMLElement) || !target.hasAttribute('data-row-main')) return;
    const key = e.key;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key) || e.altKey) return;
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-row-main]'));
    const at = rows.indexOf(target);
    const next =
      key === 'Home'
        ? rows[0]
        : key === 'End'
          ? rows.at(-1)
          : rows[Math.max(0, Math.min(rows.length - 1, at + (key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    e.preventDefault();
    next.focus();
  };

  const open = (id: string): void => {
    // Read at click time, so this panel does not subscribe to the whole map.
    const opened = useChatStore.getState().conversations[id];
    const title = opened?.title ?? 'conversation';
    const count = opened?.messages.length ?? 0;
    void navigate(`/c/${id}`);
    onNavigate?.();
    // Move focus to the transcript and announce what opened.
    document.getElementById('transcript')?.focus({ preventScroll: true });
    announceStatus(
      count === 0
        ? `Opened ${title}.`
        : `Opened ${title}. ${count} message${count === 1 ? '' : 's'}.`,
    );
  };

  return (
    <>
      <div className="p-3 pad-short">
        <Button
          variant="outline"
          className="w-full justify-start"
          onClick={() => {
            // Push, so Back returns to where they were. The URL-sync effect only ever replaces.
            void navigate(`/c/${createInCurrentProject()}`);
            onNavigate?.();
          }}
        >
          <Plus />
          New conversation
        </Button>
      </div>

      <div className="px-3 pb-2">
        <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 focus-within:border-brand focus-within:ring-2 focus-within:ring-ring/25">
          <Search aria-hidden className="size-3.5 shrink-0 text-ink-subtle" />
          <input
            // A data attribute, not an `id`: this component renders twice (column and drawer).
            data-conversation-search=""
            // The accessible name moves onto the input with the id: a `<label htmlFor>` cannot
            // address one of two identical ids, and this component is rendered twice.
            aria-label="Search conversations"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-subtle"
          />
          {/* The jump-anywhere switcher, which the field above is easily mistaken for: this filters
              the list, that opens a conversation or starts one. One control for both kinds of
              input: the key to press where there is a keyboard, a word to tap where there is not. */}
          <button
            type="button"
            onClick={() => {
              onNavigate?.();
              openSwitcher();
            }}
            className="focus-ring tap-target shrink-0 rounded border border-border-subtle bg-surface-sunken px-1.5 py-0.5 text-2xs leading-none text-ink-muted hover:text-ink"
          >
            {/* The visible keys come first in the name, so a voice user can say what they see. */}
            <kbd className="hidden font-sans pointer-fine:inline">{`${modKey()} K`}</kbd>
            <span className="pointer-fine:sr-only-live">Switch</span>
            <span className="sr-only-live"> to open the quick switcher</span>
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <RovingRow.Provider value={roving}>
          {/* The arrows move between the rows' buttons, which hold the focus; this only hears them bubble. */}
          {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
          <nav
            aria-label="Conversations"
            ref={listRef}
            onScroll={measureScroll}
            onKeyDown={onListKeyDown}
            className="flex-1 overflow-y-auto px-2 pb-3"
          >
            {needle && layout.matches === 0 && (
              <p className="px-2.5 py-2 text-xs text-ink-muted">
                Nothing matches “{query.trim()}”. Only conversations stored in this browser are
                searched.
              </p>
            )}

            {/* Pinned above everything while something is waiting on the person: a question, an
            approval or a failure. A conversation is listed here or in its group, never both. */}
            {layout.strip.length > 0 && (
              <section>
                <h2 className="flex items-center gap-1.5 px-2.5 pt-1 pb-1 text-2xs font-semibold tracking-wide text-warn-ink uppercase">
                  Needs you
                  <Badge tone="warn">{layout.strip.length}</Badge>
                  {serviceDown && (
                    <span className="text-2xs font-normal normal-case">last known</span>
                  )}
                </h2>
                <ul aria-label="Needs you" className="space-y-1">
                  {layout.strip.map((id) => (
                    <ConversationRow
                      key={id}
                      id={id}
                      active={id === activeId}
                      onSelect={() => open(id)}
                      showProject={enabled}
                      decidable
                    />
                  ))}
                </ul>
              </section>
            )}

            {enabled ? (
              <Suspense
                fallback={<FlatGroups groups={layout.groups} activeId={activeId} onOpen={open} />}
              >
                <ProjectGroups
                  groups={layout.groups}
                  activeId={activeId}
                  searching={Boolean(needle)}
                  onOpen={open}
                />
              </Suspense>
            ) : (
              <FlatGroups groups={layout.groups} activeId={activeId} onOpen={open} />
            )}

            {/* Only when the service advertised another page; hidden during search, which reads only local conversations. */}
            {loadMoreSessions && !needle && (
              <div className="px-1 pt-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  disabled={loadingMore}
                  onClick={loadMoreSessions}
                >
                  {/* The label says whether this press is a retry. */}
                  {loadingMore
                    ? 'Loading…'
                    : moreFailed === 'retry'
                      ? 'Retry loading earlier conversations'
                      : 'Load earlier conversations'}
                </Button>
              </div>
            )}

            {/* After a final failure, say the list is incomplete where the control was. */}
            {moreFailed === 'final' && !needle && (
              <div className="px-1 pt-2">
                <StatusDot
                  status="warn"
                  label="Could not load earlier conversations — the service would not resume this listing. Only the conversations above are shown."
                  className="items-start text-2xs leading-snug"
                />
              </div>
            )}
          </nav>
        </RovingRow.Provider>
        {/* More below the fold: a soft edge, not a scrollbar, tells a short window there is a list. */}
        {moreBelow && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface-sunken to-transparent"
          />
        )}
      </div>

      {/* In a short window the footer scrolls inside a share of it, so the list keeps its rows. */}
      <div className="space-y-2 border-t border-border-subtle p-3 footer-short">
        {/* Non-conversation screens: the one that changes (Activity) stays in reach; the rest sit
            behind "More", which still carries the review count. */}
        <nav aria-label="Other views" className="flex flex-col gap-1">
          {/* The day's start: what waits on the person and every conversation by project. */}
          <SidebarLink to="/overview" icon={<LayoutDashboard />} onNavigate={onNavigate}>
            Overview
          </SidebarLink>
          {/* What is running and waiting across conversations; the count is the work in flight. */}
          <SidebarLink
            to="/activity"
            icon={<Activity />}
            onNavigate={onNavigate}
            count={layout.working}
            countLabel="running"
          >
            Activity
          </SidebarLink>
          <MoreViews awaiting={awaiting} onNavigate={onNavigate} />
        </nav>

        {throttled && (
          <StatusDot
            status="warn"
            label="Watching fewer conversations for finished jobs — the service limited concurrent streams."
            className="items-start text-2xs leading-snug"
          />
        )}

        {/* Low-key notice: completed-job notifications are failing. */}
        {streamsFailing && (
          <StatusDot
            status="warn"
            label="Not receiving finished-job notifications — the connection to the service keeps failing."
            className="items-start text-2xs leading-snug"
          />
        )}

        {degraded === 'degraded' && (
          <StatusDot
            status="warn"
            label="Showing local conversations only — the service did not return a list."
            className="items-start text-2xs leading-snug"
          />
        )}
      </div>
    </>
  );
}

export function Sidebar(): React.JSX.Element {
  return (
    <aside className="hidden w-sidebar shrink-0 flex-col border-r border-border-subtle bg-surface-sunken lg:flex">
      <SidebarBody />
    </aside>
  );
}
