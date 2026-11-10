/**
 * Keeps the open-tab list in step with the page: loads the account's own list once sign-in has
 * settled, opens the conversation on screen, drops deleted ones. The strip itself is in its own
 * chunk (`TabStrip.tsx`) and is only fetched once there are two tabs to show; this part is small
 * and runs on every page, so tabs are kept even while the strip is not drawn.
 */

import { useEffect } from 'react';
import { useAuth } from '../auth/AuthContext.tsx';
import { useChatStore } from './chatStore.ts';
import { useTabs } from './tabs.ts';

/** How many of the listed conversations still exist, as ids; the strip draws from these. */
export function useTabSync(activeId: string | undefined): number {
  // Until sign-in settles the store holds the anonymous slot; tabs opened then would be filed under
  // it and lost when the account's own list loads.
  const { settled } = useAuth();
  const viewer = useChatStore((s) => s.viewer);
  const ids = useTabs((s) => s.ids);
  const account = useTabs((s) => s.account);
  const present = useChatStore((s) => ids.filter((id) => s.conversations[id]).join(','));

  useEffect(() => {
    if (settled && account !== (viewer ?? null)) useTabs.getState().load(viewer ?? null);
  }, [settled, viewer, account]);

  useEffect(() => {
    if (settled && account === (viewer ?? null) && activeId) {
      if (useChatStore.getState().conversations[activeId]) useTabs.getState().open(activeId);
    }
  }, [settled, viewer, activeId, account]);

  useEffect(() => {
    if (!settled) return;
    useTabs.getState().prune((id) => Boolean(useChatStore.getState().conversations[id]));
  }, [settled, present]);

  return present ? present.split(',').length : 0;
}
