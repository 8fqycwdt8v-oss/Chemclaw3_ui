/**
 * Opening the quick switcher from somewhere that does not own it (the sidebar's search field). The
 * shell registers how; with none registered nothing happens.
 */

let open: (() => void) | null = null;

/** Register the shell's way of opening the switcher; returns a disposer. */
export function setSwitcherOpener(fn: (() => void) | null): () => void {
  open = fn;
  return () => {
    if (open === fn) open = null;
  };
}

export function openSwitcher(): void {
  open?.();
}
