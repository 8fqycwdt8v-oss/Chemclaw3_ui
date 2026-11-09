/**
 * The sidebar's project groups: collapsible headers with a one-line aggregate, project actions
 * (create, rename, colour, archive) and drop targets for dragging a row. Loaded only when the
 * service has projects (`api/projects.ts`); without them the sidebar is the flat list.
 */

import { focusSoon } from '../lib/focus.ts';
import { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FolderInput,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Archive,
} from 'lucide-react';
import { create } from 'zustand';
import { PROJECT_COLORS, type Project, type ProjectColor } from '../api/projects.ts';
import { useAuth } from '../auth/AuthContext.tsx';
import { activeProjects, isKnownConversation, useProjects } from '../state/projects.ts';
import { addProject, editProject, moveToProject, removeProject } from '../state/projectEdits.ts';
import { resetWithHistory, useChatStore } from '../state/chatStore.ts';
import { sidebarCollapsedKey } from '../state/storageKeys.ts';
import { NO_PROJECT, SHARED, type SidebarGroup } from '../state/sidebarLayout.ts';
import { ProjectDot, ProjectMonogram } from './chem/ProjectDot.tsx';
import { CONVERSATION_DRAG_TYPE, ConversationRow, RenameField } from './Sidebar.tsx';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** The folded groups stored for an account, `[]` where there are none or storage is blocked. */
function readCollapsed(account: string | null): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(sidebarCollapsedKey(account)) ?? '[]');
    if (Array.isArray(raw)) return raw.filter((k): k is string => typeof k === 'string');
  } catch {
    // Private mode or blocked storage: groups start open and are not remembered.
  }
  return [];
}

/** Which groups are folded, remembered in this browser per account; both copies of the sidebar share it. */
const useCollapsed = create<{ keys: string[]; toggle: (key: string) => void }>()((set, get) => ({
  keys: readCollapsed(useChatStore.getState().viewer),
  toggle(key) {
    const keys = get().keys.includes(key)
      ? get().keys.filter((k) => k !== key)
      : [...get().keys, key];
    set({ keys });
    try {
      localStorage.setItem(
        sidebarCollapsedKey(useChatStore.getState().viewer),
        JSON.stringify(keys),
      );
    } catch {
      // Not remembered; the fold still works for this visit.
    }
  },
}));

// The account is known only once sign-in has settled, and can change under a mounted sidebar.
useChatStore.subscribe((s, prev) => {
  if (s.viewer !== prev.viewer) useCollapsed.setState({ keys: readCollapsed(s.viewer) });
});
resetWithHistory(() => useCollapsed.setState({ keys: [] }));

/** "2 running, 3 new": only what is non-zero; the group heading's accessible description. */
export function aggregate(group: Pick<SidebarGroup, 'running' | 'news'>): string {
  return [group.running > 0 && `${group.running} running`, group.news > 0 && `${group.news} new`]
    .filter(Boolean)
    .join(', ');
}

/** A glyph and a number per count, so the name never has to share its row with a sentence. */
function GroupCounts({
  running,
  news,
}: {
  running: number;
  news: number;
}): React.JSX.Element | null {
  if (running === 0 && news === 0) return null;
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center gap-2 text-2xs text-ink-muted tabular-nums"
    >
      {running > 0 && (
        <span className="inline-flex items-center gap-0.5">
          <svg viewBox="0 0 16 16" className="size-3 text-brand" fill="none">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2.5" opacity="0.3" />
            <path
              d="M8 2a6 6 0 0 1 6 6"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </svg>
          {running}
        </span>
      )}
      {news > 0 && (
        <span className="inline-flex items-center gap-1">
          <span className="size-2 rounded-full bg-brand" />
          {news}
        </span>
      )}
    </span>
  );
}

const COLOR_NAME: Record<ProjectColor, string> = {
  sky: 'Sky',
  teal: 'Teal',
  amber: 'Amber',
  rose: 'Rose',
  violet: 'Violet',
  slate: 'Slate',
};

/** The new-project form: a name, one of six colours, Enter to create. */
function NewProject(): React.JSX.Element {
  const { auth } = useAuth();
  const creating = useProjects((s) => s.creating);
  const used = useProjects((s) => s.projects.length);
  const [color, setColor] = useState<ProjectColor>(
    PROJECT_COLORS[used % PROJECT_COLORS.length] ?? 'sky',
  );
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const group = useId();
  const field = useRef<HTMLInputElement>(null);
  // The form opens because a person asked for it, so the name field is where they are going.
  useEffect(() => field.current?.focus(), []);
  const close = (): void => {
    useProjects.setState({ creating: null });
    // The form was opened from this button; it is gone now, and focus goes back to it.
    focusSoon('[data-new-project]');
  };

  return (
    <form
      className="mx-1 mb-2 space-y-2 rounded-lg border border-border-subtle bg-surface p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || !name.trim()) return;
        setBusy(true);
        void addProject(auth, name, color).then((id) => {
          setBusy(false);
          if (!id) return;
          if (creating?.move) void moveToProject(auth, creating.move, id);
          close();
        });
      }}
    >
      <input
        ref={field}
        aria-label="Project name"
        placeholder="Project name"
        maxLength={60}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        className="focus-ring w-full rounded-md border border-border-subtle bg-surface-raised px-2 py-1.5 text-sm"
      />
      <fieldset className="flex items-center gap-1.5">
        <legend className="sr-only-live">Colour</legend>
        {PROJECT_COLORS.map((c) => (
          <label
            key={c}
            className={cn(
              'flex size-6 cursor-pointer items-center justify-center rounded-full border-2 border-transparent',
              'has-checked:border-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
            )}
          >
            <input
              type="radio"
              name={group}
              value={c}
              checked={color === c}
              onChange={() => setColor(c)}
              className="sr-only-live"
            />
            <ProjectDot color={c} className="size-3.5" />
            <span className="sr-only-live">{COLOR_NAME[c]}</span>
          </label>
        ))}
      </fieldset>
      <div className="flex justify-end gap-1.5">
        <Button type="button" variant="ghost" size="sm" onClick={close}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy || !name.trim()}>
          Create
        </Button>
      </div>
    </form>
  );
}

function ProjectMenu({
  project,
  onRename,
}: {
  project: Project;
  onRename: () => void;
}): React.JSX.Element {
  const { auth } = useAuth();
  // The field opens once the menu has finished closing; the menu would pull focus back out.
  const renaming = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={`Actions for project ${project.name}`}
          data-project-actions={project.id}
          className="shrink-0"
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(e) => {
          if (!renaming.current) return;
          renaming.current = false;
          e.preventDefault();
          onRename();
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            renaming.current = true;
          }}
        >
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Colour</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={project.color}
              onValueChange={(value) =>
                void editProject(auth, project.id, { color: value as ProjectColor })
              }
            >
              {PROJECT_COLORS.map((c) => (
                <DropdownMenuRadioItem key={c} value={c}>
                  <ProjectDot color={c} />
                  {COLOR_NAME[c]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onSelect={() => void editProject(auth, project.id, { archived: true })}>
          <Archive />
          Archive project
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function GroupHeader({
  group,
  project,
  title,
  open,
  listId,
  onToggle,
  droppable,
}: {
  group: SidebarGroup;
  project: Project | undefined;
  title: string;
  open: boolean;
  listId: string;
  onToggle: () => void;
  droppable: boolean;
}): React.JSX.Element {
  const { auth } = useAuth();
  const [over, setOver] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const summary = aggregate(group);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div
      className={cn(
        'flex items-center gap-1 rounded-lg pt-3 pr-1 pb-1 pl-1 transition-colors',
        over && 'bg-brand-soft ring-2 ring-brand',
      )}
      onDragOver={(e) => {
        if (!droppable || !e.dataTransfer.types.includes(CONVERSATION_DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(CONVERSATION_DRAG_TYPE);
        if (!droppable || !isKnownConversation(id)) return;
        e.preventDefault();
        void moveToProject(auth, id, group.projectId);
      }}
    >
      {renaming && project ? (
        <div className="min-w-0 flex-1">
          <RenameField
            initial={project.name}
            label="Project name"
            onDone={(next, byKey) => {
              setRenaming(false);
              if (byKey) focusSoon(`[data-project-actions="${project.id}"]`);
              if (next?.trim() && next.trim() !== project.name) {
                void editProject(auth, project.id, { name: next.trim() });
              }
            }}
          />
        </div>
      ) : (
        <h2 className="min-w-0 flex-1 text-2xs">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-expanded={open}
                aria-controls={listId}
                onClick={onToggle}
                className="focus-ring flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-surface-raised/60"
              >
                <Chevron aria-hidden className="size-3.5 shrink-0 text-ink-subtle" />
                {project && <ProjectMonogram name={project.name} color={project.color} />}
                {/* The name takes what the counts leave and truncates; the counts never do. */}
                <span className="min-w-0 flex-1 truncate font-semibold text-ink-muted">
                  {title}
                </span>
                {/* The counts are glyphs and numbers; in words they follow the name. */}
                {summary && <span className="sr-only-live">{`, ${summary}`}</span>}
                <GroupCounts running={group.running} news={group.news} />
              </button>
            </TooltipTrigger>
            <TooltipContent>{summary ? `${title} — ${summary}` : title}</TooltipContent>
          </Tooltip>
        </h2>
      )}
      {project && !renaming && <ProjectMenu project={project} onRename={() => setRenaming(true)} />}
    </div>
  );
}

/** "Move to project…": the keyboard and touch way to what dragging a row onto a group does. */
/**
 * Delete an archived project. Two presses, because a project cannot be got back; its conversations
 * are not deleted, they are listed under "No project".
 */
function DeleteArchived({ project }: { project: Project }): React.JSX.Element {
  const { auth } = useAuth();
  const [sure, setSure] = useState(false);
  const holder = useRef<HTMLSpanElement>(null);
  // The button that was pressed is replaced, so focus moves with the question.
  useEffect(() => {
    if (sure) holder.current?.querySelector('button')?.focus();
  }, [sure]);
  return (
    <span ref={holder}>
      {sure ? (
        <Button
          variant="ghost"
          size="xs"
          className="text-danger-ink"
          aria-label={`Confirm: delete project ${project.name}; its conversations stay`}
          onClick={() => void removeProject(auth, project.id)}
          onBlur={() => setSure(false)}
        >
          Delete?
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          aria-label={`Delete project ${project.name}`}
          onClick={() => setSure(true)}
        >
          Delete
        </Button>
      )}
    </span>
  );
}

export function MoveMenu({ id }: { id: string }): React.JSX.Element {
  const { auth } = useAuth();
  const projects = useProjects((s) => s.projects);
  const current = useChatStore((s) => s.conversations[id]?.projectId ?? null);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderInput />
        Move to project…
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={current ?? NO_PROJECT}
          onValueChange={(value) =>
            void moveToProject(auth, id, value === NO_PROJECT ? null : value)
          }
        >
          <DropdownMenuRadioItem value={NO_PROJECT}>No project</DropdownMenuRadioItem>
          {activeProjects(projects).map((p) => (
            <DropdownMenuRadioItem key={p.id} value={p.id}>
              <ProjectDot color={p.color} />
              <span className="truncate">{p.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => useProjects.setState({ creating: { move: id } })}>
          <FolderPlus />
          New project…
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function ProjectGroups({
  groups,
  activeId,
  searching,
  onOpen,
}: {
  groups: SidebarGroup[];
  activeId: string | null;
  searching: boolean;
  onOpen: (id: string) => void;
}): React.JSX.Element {
  const { auth } = useAuth();
  const projects = useProjects((s) => s.projects);
  const creating = useProjects((s) => s.creating);
  const folded = useCollapsed((s) => s.keys);
  const toggle = useCollapsed((s) => s.toggle);
  const base = useId();
  const [showArchived, setShowArchived] = useState(false);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const archived = projects.filter((p) => p.archived);
  // An archived project's conversations stay with it, in the archive section below.
  const parked = new Map(groups.filter((g) => g.archived).map((g) => [g.projectId, g]));
  const live = groups.filter((g) => !g.archived);
  const hasProjects = live.some((g) => g.projectId !== null);
  // A search shows every match; hiding results inside a folded group would read as "none".
  const isOpen = (key: string): boolean => searching || !folded.includes(key);

  return (
    <>
      {hasProjects ? (
        <div className="flex items-center justify-between px-2.5 pt-1">
          <span className="text-2xs font-semibold tracking-wide text-ink-subtle uppercase">
            Projects
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="New project"
            data-new-project=""
            onClick={() => useProjects.setState({ creating: { move: null } })}
          >
            <FolderPlus />
          </Button>
        </div>
      ) : (
        // With none yet, the way in is a labelled button, not an unlabelled icon.
        !creating && (
          <div className="px-1 pt-1">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-ink-muted"
              data-new-project=""
              onClick={() => useProjects.setState({ creating: { move: null } })}
            >
              <FolderPlus />
              New project
            </Button>
            <p className="px-2.5 text-2xs text-ink-subtle">Group related conversations.</p>
          </div>
        )
      )}
      {creating && <NewProject />}

      {live.map((group) => {
        const project = group.projectId ? byId.get(group.projectId) : undefined;
        const listId = `${base}-${group.key}`;
        const showHeader = group.key !== NO_PROJECT || hasProjects;
        // Empty groups other than a project are noise, and so is any group a search emptied.
        if (!group.ids.length && group.key === SHARED) return null;
        if (!group.ids.length && searching) return null;
        if (!group.ids.length && group.key === NO_PROJECT && !hasProjects) return null;
        const open = isOpen(group.key);
        return (
          <section key={group.key}>
            {showHeader && (
              <GroupHeader
                group={group}
                project={project}
                title={project?.name ?? (group.key === SHARED ? 'Shared with me' : 'No project')}
                open={open}
                listId={listId}
                onToggle={() => toggle(group.key)}
                droppable={group.key !== SHARED}
              />
            )}
            {open && (
              <ul
                id={listId}
                aria-label={
                  project?.name ?? (group.key === SHARED ? 'Shared with me' : 'No project')
                }
                className="space-y-1"
              >
                {group.ids.map((id) => (
                  <ConversationRow
                    key={id}
                    id={id}
                    active={id === activeId}
                    onSelect={() => onOpen(id)}
                  />
                ))}
                {!group.ids.length && project && (
                  <li className="px-2.5 py-1 text-2xs text-ink-subtle">
                    {group.hoisted > 0
                      ? `${group.hoisted} ${group.hoisted === 1 ? 'is' : 'are'} in Needs you above.`
                      : 'Empty. Use ⋯ → Move to project… on a conversation, or drag one onto the heading.'}
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}

      {archived.length > 0 &&
        (!searching || [...parked.values()].some((g) => g.ids.length > 0)) && (
          <div className="px-1 pt-3">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start text-ink-muted"
              // A search shows every match, folded or not.
              aria-expanded={showArchived || searching}
              onClick={() => setShowArchived((v) => !v)}
            >
              {showArchived || searching ? <ChevronDown /> : <ChevronRight />}
              Archived projects ({archived.length})
            </Button>
            {(showArchived || searching) && (
              <ul aria-label="Archived projects" className="space-y-1">
                {archived
                  .filter((p) => !searching || (parked.get(p.id)?.ids.length ?? 0) > 0)
                  .map((p) => {
                    const held = parked.get(p.id)?.ids ?? [];
                    return (
                      <li key={p.id} className="px-2 py-1 text-sm">
                        <div className="flex items-center gap-2">
                          <ProjectDot color={p.color} />
                          <span className="min-w-0 flex-1 truncate text-ink-muted">{p.name}</span>
                          <Button
                            variant="ghost"
                            size="xs"
                            aria-label={`Restore project ${p.name}`}
                            onClick={() => void editProject(auth, p.id, { archived: false })}
                          >
                            Restore
                          </Button>
                          <DeleteArchived project={p} />
                        </div>
                        {held.length > 0 && (
                          <ul aria-label={`${p.name}, archived`} className="mt-1 space-y-1">
                            {held.map((id) => (
                              <ConversationRow
                                key={id}
                                id={id}
                                active={id === activeId}
                                onSelect={() => onOpen(id)}
                              />
                            ))}
                          </ul>
                        )}
                      </li>
                    );
                  })}
              </ul>
            )}
          </div>
        )}
    </>
  );
}
