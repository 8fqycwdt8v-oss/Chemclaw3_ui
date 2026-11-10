/**
 * App-level keyboard shortcuts. Rules:
 * - Every binding has a modifier and is suppressed inside text controls, except one that opts in
 *   (`inText`): a command chord that cannot insert a character and is read with the platform's own
 *   modifier only, so it works from the composer after pressing Enter. Alt chords are the second
 *   kind (`inText: 'not-mac'`): Option+arrows are text navigation on macOS (by word or paragraph,
 *   extending the selection with Shift) and nothing in a text field elsewhere.
 * - No browser binding a chemist relies on is shadowed (Ctrl/Cmd+F stays find-in-page).
 * - Escape is not bound; Radix owns it for sheets, dialogs and menus.
 * - `?` opens the sheet listing them all.
 */

import { useEffect } from 'react';

/** One binding: how to say it, what it does, and what to call it in the list. */
export interface Shortcut {
  /** `key` as the browser reports it, lowercased. */
  key: string;
  /** Ctrl on Windows/Linux, Cmd on macOS — the platform's own "this is an app command" modifier. */
  mod?: boolean;
  shift?: boolean;
  /** Option on macOS. A binding that does not ask for Alt does not fire with it held. */
  alt?: boolean;
  /**
   * Fires inside a text control too. `true`: only with `mod`, and only with the platform's own
   * modifier. `'not-mac'`: an Alt chord, off macOS only (never inside a `<select>`, where Alt+Down
   * opens the list).
   */
  inText?: boolean | 'not-mac';
  /** What the sheet calls it. */
  label: string;
  run: () => void;
}

/** Whether the event landed somewhere the reader is composing text. */
function inTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** The platform's command modifier, so one binding reads correctly on both. */
export const modKey = (): string =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';

/** The Alt key as the platform writes it. */
export const altName = (): string => (modKey() === '⌘' ? '⌥' : 'Alt');

/** Render one binding the way the sheet shows it. */
export const describeShortcut = (s: Shortcut): string =>
  [
    s.mod ? modKey() : '',
    s.alt ? altName() : '',
    s.shift ? 'Shift' : '',
    KEY_NAMES[s.key] ?? s.key.toUpperCase(),
  ]
    .filter(Boolean)
    .join(' + ');

const KEY_NAMES: Record<string, string> = { ' ': 'Space', arrowup: '↑', arrowdown: '↓' };

const isMac = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function useShortcuts(shortcuts: Shortcut[]): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      // `?` is the one binding without a command modifier, because it is punctuation rather than a
      // letter and cannot be produced by ordinary prose keystrokes outside a text control — which
      // this still refuses to fire inside.
      // A key that composes text (IME) is not a command, wherever the caret is.
      if (e.isComposing || e.keyCode === 229) return;
      const typing = inTextEntry(e.target);
      // Skip while a modal is open: window listeners ignore focus traps, so a shortcut could
      // navigate away and lose an editor's unsaved draft (SPA navigation fires no `beforeunload`).
      // Radix sets `data-scroll-locked` on `<body>` exactly while a modal owns the screen.
      // A menu is not modal and sets no lock, but it owns the arrow keys while it is open.
      if (
        document.body.hasAttribute('data-scroll-locked') ||
        document.querySelector('[data-radix-menu-content]')
      )
        return;
      const mod = e.metaKey || e.ctrlKey;
      for (const shortcut of shortcuts) {
        if (e.key.toLowerCase() !== shortcut.key) continue;
        if (Boolean(shortcut.mod) !== mod) continue;
        if (Boolean(shortcut.shift) !== e.shiftKey) continue;
        if (Boolean(shortcut.alt) !== e.altKey) continue;
        if (typing) {
          // Ctrl+K in a macOS text field is "kill to end of line", so there only Cmd counts.
          const own = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
          const allowed =
            shortcut.inText === 'not-mac'
              ? !isMac() && !(e.target instanceof HTMLSelectElement)
              : shortcut.inText && shortcut.mod && own;
          if (!allowed) continue;
        }
        e.preventDefault();
        shortcut.run();
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcuts]);
}
