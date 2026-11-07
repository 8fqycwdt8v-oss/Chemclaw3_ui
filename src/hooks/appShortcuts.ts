/**
 * The app's keyboard bindings. A function of what they act on, so the list the shell binds is the
 * one tests exercise.
 */

import { announceStatus } from '../state/announce.ts';
import { useChatStore } from '../state/chatStore.ts';
import { listedOrder, neighbour, nextAttention, type Direction } from '../state/navigation.ts';
import { projectsEnabled, useProjects } from '../state/projects.ts';
import { stopTurn } from '../state/sendMessage.ts';
import type { Shortcut } from './useShortcuts.ts';

export interface ShortcutActions {
  navigate: (to: string) => void;
  openSwitcher: () => void;
  showShortcuts: () => void;
}

export function appShortcuts({
  navigate,
  openSwitcher,
  showShortcuts,
}: ShortcutActions): Shortcut[] {
  const go = (id: string | null): void => {
    if (!id) return;
    navigate(`/c/${id}`);
    announceStatus(`Opened ${useChatStore.getState().conversations[id]?.title ?? 'conversation'}.`);
  };
  const order = (): string[] => {
    const projects = useProjects.getState();
    return listedOrder(
      useChatStore.getState(),
      !document.hidden,
      projectsEnabled(projects) ? projects.projects : null,
    );
  };
  // The address first: a held key repeats faster than a route renders, and the store's active
  // conversation follows the address a beat later.
  const current = (): string | null =>
    /^\/c\/([^/]+)/.exec(window.location.pathname)?.[1] ?? useChatStore.getState().activeId;
  const step = (dir: Direction) => (): void => go(neighbour(order(), current(), dir));
  const attention = (dir: Direction) => (): void => {
    const s = useChatStore.getState();
    const target = nextAttention(s, order(), current(), dir);
    if (target) go(target);
    else announceStatus('Nothing is waiting on you.');
  };
  return [
    {
      key: 'k',
      mod: true,
      // The one binding that also works while typing: it inserts nothing, and the composer is
      // where the cursor is after sending. First in the switcher is "New conversation".
      inText: true,
      label: 'Switch conversation or start a new one',
      run: () => openSwitcher(),
    },
    {
      key: '/',
      mod: true,
      label: 'Search conversations',
      // Two copies of the sidebar exist (column and drawer); focus the one that is visible
      // (`offsetParent`).
      run: () => {
        const boxes = Array.from(
          document.querySelectorAll<HTMLInputElement>('[data-conversation-search]'),
        );
        (boxes.find((box) => box.offsetParent !== null) ?? boxes[0])?.focus();
      },
    },
    {
      key: 'j',
      mod: true,
      label: 'Write a message',
      run: () => document.getElementById('composer-input')?.focus(),
    },
    // Alt chords work from the composer off macOS; on a Mac Option+arrows move the caret, so
    // there the chords are Cmd+Option (below). Not Mod+Shift+U for any of them: Edge reads the
    // page aloud on it and Linux takes it for Unicode entry.
    { key: 'arrowdown', alt: true, inText: 'not-mac', label: 'Next conversation', run: step(1) },
    {
      key: 'arrowup',
      alt: true,
      inText: 'not-mac',
      label: 'Previous conversation',
      run: step(-1),
    },
    {
      key: 'arrowdown',
      alt: true,
      shift: true,
      inText: 'not-mac',
      label: 'Next that needs you',
      run: attention(1),
    },
    {
      key: 'arrowup',
      alt: true,
      shift: true,
      inText: 'not-mac',
      label: 'Previous that needs you',
      run: attention(-1),
    },
    // The same two from anywhere, the composer included, on every platform.
    {
      key: 'arrowdown',
      mod: true,
      alt: true,
      inText: true,
      label: 'Next that needs you, also while typing',
      run: attention(1),
    },
    {
      key: 'arrowup',
      mod: true,
      alt: true,
      inText: true,
      label: 'Previous that needs you, also while typing',
      run: attention(-1),
    },
    {
      key: '.',
      mod: true,
      // While an answer is running the cursor is in the composer, so Stop must work there too:
      // the chord inserts nothing.
      inText: true,
      label: 'Stop this conversation’s answer',
      run: () => {
        // The conversation on screen only: on a panel route the last one opened is not in front.
        const id = useChatStore.getState().screenId;
        if (!id || !useChatStore.getState().turns[id]) return;
        stopTurn(id);
        announceStatus('Stopping the answer.');
      },
    },
    {
      key: '?',
      shift: true,
      label: 'Show this list',
      run: () => showShortcuts(),
    },
  ];
}
