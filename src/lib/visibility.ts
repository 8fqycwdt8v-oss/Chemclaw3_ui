/** Whether the tab is in front of the person, as a hook (`document.visibilityState`). */

import { useSyncExternalStore } from 'react';

function subscribe(listener: () => void): () => void {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

const snapshot = (): boolean => !document.hidden;

/** `true` while the tab is visible. Server-safe: assumes visible where there is no document. */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    typeof document === 'undefined' ? () => () => undefined : subscribe,
    typeof document === 'undefined' ? () => true : snapshot,
    () => true,
  );
}
