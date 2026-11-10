/**
 * Where focus goes when a dialog or sheet closes. Radix hands it to the dialog's own `Trigger` and
 * to nothing when there is none: a panel opened by a key, or from a menu item, would drop it on
 * `<body>`. This remembers what held focus when the panel opened and gives it back; when that has
 * since gone (a menu item closes with its menu) the composer is where the next words go.
 *
 * A caller's own `onOpenAutoFocus` / `onCloseAutoFocus` still run first and win by preventing
 * default.
 */

import { useRef } from 'react';

/**
 * What a pointer press last landed on, while it can still be what opened something. Safari and
 * Firefox on macOS do not focus a button when it is clicked, so `document.activeElement` is
 * `<body>` after the click that opens a panel and there is nothing to give focus back to.
 * Any key press, or time passing, makes it stale.
 */
const POINTER_WINDOW_MS = 3_000;
let pressed: { el: HTMLElement; at: number } | null = null;

if (typeof document !== 'undefined') {
  document.addEventListener(
    'pointerdown',
    (event) => {
      const hit =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('button, a[href], [role="button"], [tabindex]')
          : null;
      pressed = hit ? { el: hit, at: Date.now() } : null;
    },
    true,
  );
  document.addEventListener('keydown', () => (pressed = null), true);
}

/** What should get focus back when the panel being opened now closes. */
export function currentOpener(): Element | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  if (active && active !== document.body) return active;
  return pressed && pressed.el.isConnected && Date.now() - pressed.at < POINTER_WINDOW_MS
    ? pressed.el
    : active;
}

type Handlers = {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

export function useReturnFocus({
  onOpenAutoFocus,
  onCloseAutoFocus,
}: Handlers): Required<Handlers> {
  const opener = useRef<Element | null>(null);
  return {
    onOpenAutoFocus: (event) => {
      opener.current = currentOpener();
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus: (event) => {
      onCloseAutoFocus?.(event);
      if (event.defaultPrevented) return;
      const back = opener.current;
      opener.current = null;
      const target =
        back instanceof HTMLElement && back !== document.body && back.isConnected
          ? back
          : document.getElementById('composer-input');
      if (target) {
        event.preventDefault();
        target.focus();
      }
    },
  };
}
