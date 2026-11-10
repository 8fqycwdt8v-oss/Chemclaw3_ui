/**
 * Who is in a conversation, and the controls each holds.
 *
 * Membership grants reach, not authority: a member reads and sends, and each message runs as the
 * sender. Plans are decided by the turn's author; delete and branch stay the owner's. The owner
 * sees everyone, admits by account id and removes anyone; a member sees the roster and can leave.
 * Rules are enforced upstream; this panel hides controls that could only 403 and shows the
 * service's own message when one comes back.
 */

import { lazy, Suspense, useState } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import { api, type SessionMembersOut, type SharedSessionSummary } from '../api/client.ts';
import { ApiError } from '../api/errors.ts';
import { keys, queryClient, useApiQuery } from '../api/queryClient.ts';
import { useAuth } from '../auth/AuthContext.tsx';
import type { AuthProvider } from '../auth/types.ts';
import { useChatStore } from '../state/chatStore.ts';
import { announceStatus } from '../state/announce.ts';
import { logger } from '../lib/logger.ts';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { Loading } from '@/components/chem/Feedback';

/** How long a roster read is trusted. Short: another person can change it at any moment, and the
 *  panel is opened on purpose, so a re-read on open is the point rather than waste. */
const MEMBERS_STALE_MS = 5_000;

/**
 * Leave a conversation somebody else owns, server first (as `deleteConversation` in `Sidebar.tsx`)
 * so a failed request leaves something to retry. A 404 (already removed) counts as success. Returns
 * whether the conversation is gone.
 */
export async function leaveConversation(id: string, auth: AuthProvider): Promise<boolean> {
  const conversation = useChatStore.getState().conversations[id];
  const me = auth.account?.id;
  if (!conversation?.sessionId || !me) {
    useChatStore.getState().setBanner({
      kind: 'warn',
      text: 'Could not leave this conversation: you are not signed in.',
    });
    return false;
  }
  try {
    await api.removeMember(conversation.sessionId, me, auth);
  } catch (err) {
    if (!(err instanceof ApiError && err.kind === 'session_not_found')) {
      logger.warn('session.leave_failed', { kind: err instanceof ApiError ? err.kind : 'unknown' });
      useChatStore.getState().setBanner({
        kind: 'warn',
        text:
          err instanceof Error
            ? `You are still in this conversation: ${err.message}`
            : 'You are still in this conversation.',
        action: 'retry',
      });
      return false;
    }
  }
  // Drop the cached listing row first: the sidebar re-adopts whatever it names on remount, which
  // leaving triggers by navigating away.
  const left = conversation.sessionId;
  queryClient.setQueryData<SharedSessionSummary[]>(keys.sharedSessions, (rows) =>
    rows?.filter((row) => row.session_id !== left),
  );
  useChatStore.getState().deleteConversation(id);
  void queryClient.invalidateQueries({ queryKey: keys.sharedSessions });
  announceStatus('You left the conversation.');
  return true;
}

/**
 * The roster read, shared with the shell (`useSharedConversationSync` in `App.tsx`). Reconciles
 * `Conversation.membership` as a side effect, since this is the one read that can say "you own
 * this".
 */
export function useMembers(
  conversationId: string,
  sessionId: string | null,
  enabled: boolean,
  staleTime: number = MEMBERS_STALE_MS,
): UseQueryResult<SessionMembersOut, ApiError> {
  const { auth, ready } = useAuth();
  return useApiQuery<SessionMembersOut, ApiError>({
    queryKey: keys.members(sessionId ?? ''),
    queryFn: async () => {
      const roster = await api.listMembers(sessionId ?? '', auth);
      const me = auth.account?.id;
      if (me && roster.owner !== null) {
        useChatStore
          .getState()
          .setMembership(conversationId, roster.owner === me ? undefined : { owner: roster.owner });
      }
      return roster;
    },
    enabled: enabled && ready && Boolean(sessionId),
    staleTime,
  });
}

const MembersPanel = lazy(() =>
  import('./MembersPanelBody.tsx').then((m) => ({ default: m.MembersPanel })),
);

/**
 * The header control that opens the panel. The roster is read when the sheet opens, not per header
 * render, since most conversations have one member.
 */
export function MembersTrigger({
  conversationId,
}: {
  conversationId: string;
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false);
  const hasSession = useChatStore((s) => Boolean(s.conversations[conversationId]?.sessionId));
  const shared = useChatStore((s) => Boolean(s.conversations[conversationId]?.membership));
  if (!hasSession) return null;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={shared ? 'People in this shared conversation' : 'People in this conversation'}
        >
          <Users />
        </Button>
      </SheetTrigger>
      <SheetContent side="right" title="People in this conversation" className="w-80 p-0">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 pt-10">
          <h2 className="mb-3 text-sm font-semibold">People in this conversation</h2>
          {open && (
            <Suspense fallback={<Loading>Reading who is in this conversation…</Loading>}>
              <MembersPanel conversationId={conversationId} onLeft={() => setOpen(false)} />
            </Suspense>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
