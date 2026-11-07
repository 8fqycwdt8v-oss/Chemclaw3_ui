/**
 * The attention strip's touch hint: said once per account, on the first strip with a count to tap.
 * A hover tooltip says what a count opens, and a finger cannot hover. Its own chunk, loaded only on
 * a touch screen. The flag is written when the hint is shown, so a reload does not repeat it.
 */

import { useEffect, useState } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { STRIP_HINT_KEY } from '../state/storageKeys.ts';

/** The flag for one account (`'anon'` before sign-in). */
export const stripHintKey = (account: string | null | undefined): string =>
  `${STRIP_HINT_KEY}.${account || 'anon'}`;

/** How long the hint stays up. */
export const STRIP_HINT_MS = 8_000;

export default function StripHint(): React.JSX.Element | null {
  const [shown, setShown] = useState(false);
  const account = useChatStore((s) => s.viewer);
  useEffect(() => {
    const key = stripHintKey(account);
    // Decided after the commit, not in the effect body, so showing it is not a cascading render.
    const timer = setTimeout(() => {
      try {
        if (localStorage.getItem(key)) return;
        localStorage.setItem(key, '1');
      } catch {
        // Storage blocked: the hint is shown, and may be shown again.
      }
      setShown(true);
    }, 0);
    return () => clearTimeout(timer);
  }, [account]);
  useEffect(() => {
    if (!shown) return;
    const timer = setTimeout(() => setShown(false), STRIP_HINT_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  if (!shown) return null;
  return (
    <span
      data-strip-hint=""
      className="absolute top-full left-0 z-30 mt-1 rounded-md border border-border-subtle bg-surface-overlay px-2.5 py-1.5 text-xs whitespace-nowrap text-ink shadow-md"
    >
      Tap a count to see what needs you
    </span>
  );
}
