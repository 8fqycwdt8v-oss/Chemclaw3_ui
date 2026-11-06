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
      opener.current = document.activeElement;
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
