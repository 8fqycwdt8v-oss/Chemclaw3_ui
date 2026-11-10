/**
 * The entry points to the inline decision card (`inline/InlineAction.tsx`): whether a row has
 * anything to decide without opening its conversation, and the card itself, loaded only when a row
 * is first expanded so no surface pays for it before then.
 */

import { lazy, Suspense } from 'react';
import { useChatStore } from '../state/chatStore.ts';
import { inlineTargetOf } from '../state/inlineTarget.ts';
import { useKnownJobsRevision } from '../state/knownJobs.ts';
import { usePlanDecisionsRevision } from '../state/planDecisions.ts';

const InlineAction = lazy(() => import('./inline/InlineAction.tsx'));

/** True while the conversation holds a plan to decide or a held-open question to answer. */
export function useCanDecideInline(conversationId: string): boolean {
  useKnownJobsRevision();
  usePlanDecisionsRevision();
  return useChatStore((s) => inlineTargetOf(s, conversationId) !== null);
}

export function InlineCard({
  conversationId,
  onOpen,
}: {
  conversationId: string;
  onOpen?: () => void;
}): React.JSX.Element {
  return (
    <Suspense fallback={<p className="px-2 py-1.5 text-xs text-ink-muted">Reading…</p>}>
      <InlineAction conversationId={conversationId} {...(onOpen ? { onOpen } : {})} />
    </Suspense>
  );
}
