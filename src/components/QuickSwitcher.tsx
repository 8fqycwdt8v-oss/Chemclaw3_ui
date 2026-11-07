/**
 * The quick switcher (Mod+K): jump to a conversation, start one, or run a short action without
 * leaving the keyboard. A modal dialog holding the ARIA combobox pattern: the input keeps focus and
 * names the highlighted option with `aria-activedescendant`, the list is a listbox. Loaded the
 * first time it opens.
 */

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { CornerDownLeft, FolderInput, Plus, Search, Server, Activity, Square } from 'lucide-react';
import { useAuth } from '../auth/AuthContext.tsx';
import { useChatStore } from '../state/chatStore.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';
import { stopTurn } from '../state/sendMessage.ts';
import {
  currentProjectId,
  createInCurrentProject,
  projectsEnabled,
  useProjects,
} from '../state/projects.ts';
import { moveToProject } from '../state/projectEdits.ts';
import { sidebarLayoutKey } from '../state/sidebarLayout.ts';
import {
  itemKey,
  parseQuery,
  projectItems,
  rankConversations,
  rootItems,
  type Item,
} from '../state/switcher.ts';
import { useConversationStatus } from '../hooks/useConversationStatus.ts';
import { useDocumentVisible } from '../lib/visibility.ts';
import { announceStatus } from '../state/announce.ts';
import { LiveLine } from './LiveLine.tsx';
import { StatusGlyph, STATE_LABEL } from './chem/StatusGlyph.tsx';
import { ProjectDot, ProjectMonogram } from './chem/ProjectDot.tsx';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';

type Mode = { kind: 'root' } | { kind: 'move'; conversationId: string; title: string };

const ACTION_ICON: Record<string, React.ReactNode> = {
  activity: <Activity />,
  jobs: <Server />,
};

/** `text` with the matched stretches marked, for the letters the typed words hit. */
function Marked({
  text,
  marks,
}: {
  text: string;
  marks: readonly [number, number][];
}): React.JSX.Element {
  if (marks.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let from = 0;
  for (const [start, end] of marks) {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(
      <mark
        key={start}
        className="bg-transparent font-bold text-inherit underline decoration-2 underline-offset-2"
      >
        {text.slice(start, end)}
      </mark>,
    );
    from = end;
  }
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

function ConversationItem({
  id,
  title,
  marks,
  projectName,
  projectColor,
}: {
  id: string;
  title: string;
  marks: readonly [number, number][];
  projectName: string | null;
  projectColor: Parameters<typeof ProjectDot>[0]['color'] | null;
}): React.JSX.Element {
  const status = useConversationStatus(id);
  return (
    <>
      <StatusGlyph state={status.state} runningJobs={status.runningJobs} spoken={false} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          {/* The title keeps at least eight characters; the project gives way first. */}
          <span className="min-w-[8ch] truncate text-sm font-medium">
            <Marked text={title} marks={marks} />
          </span>
          {projectName && projectColor && (
            <span className="inline-flex max-w-[40%] min-w-0 items-center gap-1 text-2xs text-ink-muted">
              <ProjectMonogram name={projectName} color={projectColor} />
              <span className="hidden truncate sm:inline">{projectName}</span>
            </span>
          )}
        </span>
        <span className="block truncate text-2xs text-ink-muted">
          {/* Narrow rows: the name moves down to the status line, where there is room. */}
          {projectName && <span className="sm:hidden">{projectName} · </span>}
          <LiveLine status={status} fallback="" />
        </span>
      </span>
      <span className="sr-only-live">{`${STATE_LABEL[status.state]} ${status.line}`}</span>
    </>
  );
}

/** A key or filter word, set apart from the sentence around it. */
function Key({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <kbd className="rounded border border-border-subtle bg-surface px-1 py-px font-sans text-[10px] leading-tight text-ink">
      {children}
    </kbd>
  );
}

export function QuickSwitcher({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const navigate = useNavigate();
  const { auth } = useAuth();
  const base = useId();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [mode, setMode] = useState<Mode>({ kind: 'root' });
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // Whether closing should land in the composer of wherever the choice went.
  const toComposer = useRef(false);
  // What had focus when this opened (the shell mounts a fresh switcher per opening), so closing
  // without going anywhere puts it back instead of leaving focus on the page body.
  const [opener] = useState<Element | null>(() =>
    typeof document === 'undefined' ? null : document.activeElement,
  );

  const viewing = useDocumentVisible();
  const enabled = useProjects(projectsEnabled);
  const projects = useProjects((s) => s.projects);
  // Re-read the list when a state changes (an answer ends, a run starts), not per token.
  // Not computed while closed: the dialog stays mounted, and a key per store write is wasted then.
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  const stateKey = useChatStore((s) =>
    open ? sidebarLayoutKey(s, '', viewing, enabled ? projects : null) : '',
  );

  const items = useMemo<Item[]>(() => {
    const s = useChatStore.getState();
    void stateKey;
    if (mode.kind === 'move') return projectItems(text, projects);
    const currentId = currentProjectId();
    return rootItems(s, text, {
      projects: enabled ? projects : null,
      viewing,
      currentProject: currentId ? (projects.find((p) => p.id === currentId) ?? null) : null,
    });
  }, [text, mode, stateKey, enabled, projects, viewing]);

  // The highlight is an option, not a row number: a re-rank under the cursor must not change what
  // Enter opens. An option that has left the list falls back to the first.
  const found = activeKey === null ? -1 : items.findIndex((i) => itemKey(i) === activeKey);
  const at = Math.max(0, found);
  const highlight = (index: number): void => {
    const item = items[index];
    setActiveKey(item ? itemKey(item) : null);
  };
  const optionId = (i: number): string => `${base}-opt-${i}`;

  useEffect(() => {
    document.getElementById(`${base}-opt-${at}`)?.scrollIntoView({ block: 'nearest' });
  }, [base, at, items]);

  const finish = (): void => {
    toComposer.current = true;
    onOpenChange(false);
  };

  /** Go to a project: its most pressing conversation, or a new one when it holds none. */
  const goToProject = (projectId: string): void => {
    const s = useChatStore.getState();
    const project = projects.find((p) => p.id === projectId);
    const hit = project
      ? rankConversations(
          s,
          { ...parseQuery(''), project: project.name.toLowerCase() },
          projects,
          viewing,
        ).find((h) => h.project?.id === projectId)
      : undefined;
    const target = hit?.id ?? s.createConversation(projectId);
    void navigate(`/c/${target}`);
    announceStatus(
      hit ? `Opened ${hit.title}.` : `Started a conversation in ${project?.name ?? 'the project'}.`,
    );
    finish();
  };

  const run = (item: Item | undefined): void => {
    if (!item) return;
    if (item.kind === 'new') {
      void navigate(`/c/${createInCurrentProject()}`);
      finish();
    } else if (item.kind === 'conversation') {
      void navigate(`/c/${item.hit.id}`);
      announceStatus(`Opened ${item.hit.title}.`);
      finish();
    } else if (item.kind === 'project') {
      if (mode.kind === 'move') void moveToProject(auth, mode.conversationId, item.projectId);
      announceStatus(`Moved to ${item.label}.`);
      finish();
    } else if (item.id === 'activity' || item.id === 'jobs') {
      void navigate(item.id === 'activity' ? '/activity' : '/jobs');
      finish();
    } else if (item.id.startsWith('project:')) {
      goToProject(item.id.slice('project:'.length));
    } else if (item.id.startsWith('move:')) {
      const conversationId = item.id.slice('move:'.length);
      setMode({
        kind: 'move',
        conversationId,
        title: useChatStore.getState().conversations[conversationId]?.title ?? 'conversation',
      });
      setText('');
      setActiveKey(null);
    } else if (item.id.startsWith('stop:')) {
      stopTurn(item.id.slice('stop:'.length));
      announceStatus('Stopping the answer.');
      onOpenChange(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    // An IME owns its keys (`keyCode === 229` where `isComposing` is not set).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const last = items.length - 1;
    if (e.key === 'ArrowDown') highlight(at >= last ? 0 : at + 1);
    else if (e.key === 'ArrowUp') highlight(at <= 0 ? last : at - 1);
    else if (e.key === 'Home') highlight(0);
    else if (e.key === 'End') highlight(Math.max(0, last));
    else if (e.key === 'Enter') run(items[at]);
    else if (e.key === 'Backspace' && text === '' && mode.kind === 'move')
      setMode({ kind: 'root' });
    else return;
    e.preventDefault();
  };

  const matches = items.filter((i) => i.kind === 'conversation').length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Switch conversation"
        description="Type to find a conversation, then press Enter to open it. New conversation is first."
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          input.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const goingElsewhere = toComposer.current;
          toComposer.current = false;
          // The route has changed by now; the composer is where the next words go. Without a
          // choice, back where the person was, or the composer when that is gone (a closed sheet).
          requestAnimationFrame(() => {
            const back =
              !goingElsewhere &&
              opener instanceof HTMLElement &&
              opener !== document.body &&
              opener.isConnected
                ? opener
                : null;
            if (back ?? document.getElementById('composer-input')) {
              (back ?? document.getElementById('composer-input'))?.focus();
              return;
            }
            // A panel has no composer: land on the screen itself, not on nothing.
            const main = document.querySelector('main');
            main?.setAttribute('tabindex', '-1');
            main?.focus({ preventScroll: true });
          });
        }}
      >
        <div className="flex items-center gap-2 border-b border-border-subtle px-3 py-2.5">
          <Search aria-hidden className="size-4 shrink-0 text-ink-subtle" />
          {mode.kind === 'move' && (
            <span className="shrink-0 rounded-md bg-surface-sunken px-1.5 py-0.5 text-2xs text-ink-muted">
              Move “{mode.title}” to
            </span>
          )}
          <input
            ref={input}
            role="combobox"
            aria-label={mode.kind === 'move' ? 'Project' : 'Conversation'}
            aria-expanded
            aria-controls={`${base}-list`}
            aria-activedescendant={items.length > 0 ? optionId(at) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            value={text}
            placeholder={mode.kind === 'move' ? 'Find a project' : 'Find or type a command'}
            onChange={(e) => {
              setText(e.target.value);
              setActiveKey(null);
            }}
            onKeyDown={onKeyDown}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-subtle"
          />
        </div>

        <ul
          id={`${base}-list`}
          role="listbox"
          aria-label={mode.kind === 'move' ? 'Projects' : 'Conversations and actions'}
          className="min-h-0 flex-1 overflow-y-auto p-1.5"
        >
          {items.map((item, i) => (
            // The keyboard drives the listbox from the input (`onKeyDown`), as the pattern asks.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <li
              key={
                item.kind === 'conversation'
                  ? item.hit.id
                  : item.kind === 'action'
                    ? item.id
                    : item.kind === 'project'
                      ? (item.projectId ?? 'none')
                      : 'new'
              }
              id={optionId(i)}
              role="option"
              aria-selected={i === at}
              onMouseMove={() => i !== at && highlight(i)}
              onClick={() => run(item)}
              className={cn(
                'flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2',
                i === at ? 'bg-brand-soft text-brand-ink' : 'text-ink',
              )}
            >
              {item.kind === 'conversation' ? (
                <ConversationItem
                  id={item.hit.id}
                  title={item.hit.title}
                  marks={item.hit.marks}
                  projectName={item.hit.project?.name ?? null}
                  projectColor={item.hit.project?.color ?? null}
                />
              ) : (
                <>
                  <span
                    aria-hidden
                    className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4"
                  >
                    {item.kind === 'new' ? (
                      <Plus />
                    ) : item.kind === 'project' ? (
                      item.project ? (
                        <ProjectDot color={item.project.color} />
                      ) : (
                        <FolderInput />
                      )
                    ) : item.id.startsWith('stop:') ? (
                      <Square />
                    ) : item.id.startsWith('move:') || item.id.startsWith('project:') ? (
                      <FolderInput />
                    ) : (
                      ACTION_ICON[item.id]
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{item.label}</span>
                    {item.kind === 'action' && (
                      <span className="block truncate text-2xs text-ink-muted">{item.hint}</span>
                    )}
                  </span>
                </>
              )}
              {i === at && (
                <CornerDownLeft aria-hidden className="size-3.5 shrink-0 text-ink-subtle" />
              )}
            </li>
          ))}
        </ul>

        {/* Said, not only shown: the list changes under a caret that never leaves the input. */}
        <p role="status" className="sr-only-live">
          {mode.kind === 'root' && text
            ? matches === 0
              ? 'No conversation matches. New conversation is the first option.'
              : `${matches} ${matches === 1 ? 'conversation' : 'conversations'}`
            : ''}
        </p>
        {mode.kind === 'root' && text.trim() !== '' && matches === 0 && (
          <p className="px-4 py-6 text-center text-sm text-ink-muted">
            Nothing matches “{text.trim()}”.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-subtle bg-surface-sunken px-3 py-2 text-2xs text-ink-muted">
          {/* Keys a touch screen does not have. */}
          <span className="flex items-center gap-1.5 pointer-coarse:hidden">
            <Key>↑</Key>
            <Key>↓</Key> move <Key>Enter</Key> open <Key>Esc</Key> close
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            Filter
            {['is:needs', 'is:running', 'is:new', '@project'].map((chip) => (
              <button
                key={chip}
                type="button"
                className="focus-ring tap-target rounded"
                onClick={() => {
                  setText(chip === '@project' ? '@' : `${chip} `);
                  setActiveKey(null);
                  input.current?.focus();
                }}
              >
                <Key>{chip}</Key>
              </button>
            ))}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
