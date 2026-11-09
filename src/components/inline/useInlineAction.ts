/**
 * The card side of the undo queue (`state/inlineQueue.ts`): the entry for one key, a countdown
 * computed from its deadline (never from counted ticks, which a background tab throttles), the
 * network/lock reasons that disable a choice, and the auth the queued request will use.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../auth/AuthContext.tsx';
import type { TokenGetter } from '../../api/client.ts';
import { useOffline } from '../../hooks/useOffline.ts';
import { useChatStore } from '../../state/chatStore.ts';
import {
  actionsSnapshot,
  subscribeActions,
  viewAction,
  type QueuedAction,
} from '../../state/inlineQueue.ts';
import { mountTray } from './mountTray.tsx';

/** The queued action for `key`, and a registration that keeps the tray quiet while this shows it. */
export function useQueuedAction(key: string | null): QueuedAction | undefined {
  const all = useSyncExternalStore(subscribeActions, actionsSnapshot, actionsSnapshot);
  useEffect(() => (key ? viewAction(key) : undefined), [key]);
  return key ? all.find((a) => a.key === key) : undefined;
}

/** Whole seconds left in the window, never below 1 while it is open. */
export function useSecondsLeft(deadline: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [deadline]);
  return deadline === null ? 0 : Math.max(1, Math.ceil((deadline - now) / 1000));
}

/** A token getter that outlives the card: the queued request reads the auth at send time. */
export function useStableAuth(): TokenGetter {
  const { auth } = useAuth();
  const ref = useRef(auth);
  useEffect(() => {
    ref.current = auth;
  });
  return useMemo(
    () => ({
      getAccessToken: () => ref.current.getAccessToken(),
      handleUnauthorized: () => ref.current.handleUnauthorized(),
    }),
    [],
  );
}

/** Why a choice cannot be made right now, or `null`: offline, or the conversation's budget spent. */
export function useBlockedReason(conversationId: string): string | null {
  const offline = useOffline();
  const locked = useChatStore(
    (s) => s.accountLock !== false || Object.hasOwn(s.budgetLocked, conversationId),
  );
  if (offline) return 'You are offline. Decisions are paused until the connection is back.';
  if (locked) return 'The usage budget is spent, so decisions are paused here.';
  return null;
}

/** Make sure the tray that speaks for orphaned actions exists. */
export function useTray(): void {
  useEffect(() => {
    void mountTray();
  }, []);
}
