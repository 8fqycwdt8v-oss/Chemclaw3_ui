/**
 * The card shown when a "needs you" row is expanded (attention strip, sidebar, activity board):
 * which conversation and project it is, and either the plan to decide or the question to answer,
 * read when the card opens. "Open conversation" stays beside it. One component for every surface,
 * loaded only when a row is first expanded.
 *
 * Keys typed inside are not the host's: a menu's typeahead or a list's shortcuts must not see
 * them. Escape while a choice is still in its undo window takes the choice back instead of
 * closing anything.
 */

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { ProjectMonogram } from '../chem/ProjectDot.tsx';
import { useChatStore } from '../../state/chatStore.ts';
import { cancelAction } from '../../state/inlineQueue.ts';
import { inlineTargetOf } from '../../state/inlineTarget.ts';
import { useConversationStatus } from '../../hooks/useConversationStatus.ts';
import { relativeTime } from '../../lib/format.ts';
import { useProjects } from '../../state/projects.ts';
import { AnswerCard } from './AnswerCard.tsx';
import { DecisionCard } from './DecisionCard.tsx';
import { useTray } from './useInlineAction.ts';

export default function InlineAction({
  conversationId,
  onOpen,
  labelledBy,
}: {
  conversationId: string;
  /** Called before navigating, so a popover can close itself. */
  onOpen?: () => void;
  labelledBy?: string;
}): React.JSX.Element {
  useTray();
  const navigate = useNavigate();
  const title = useChatStore((s) => s.conversations[conversationId]?.title ?? 'this conversation');
  // Fixed when the card opens: a decision makes the row stop asking, and the card must still be
  // here to say what became of it.
  const [target] = useState(() => inlineTargetOf(useChatStore.getState(), conversationId));
  const kind = target?.kind ?? null;
  const sessionId = target?.sessionId ?? null;
  const projectId = useChatStore((s) => s.conversations[conversationId]?.projectId ?? null);
  const project = useProjects((s) => s.projects.find((p) => p.id === projectId) ?? null);
  const since = useConversationStatus(conversationId).since;

  return (
    // The wrapper is a group, not an interactive element; it only keeps keys away from the host.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <section
      data-inline-card=""
      tabIndex={-1}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : `Decide: ${title}`}
      className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-surface p-3 outline-none"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          const pending = e.currentTarget.querySelectorAll<HTMLElement>('[data-inline-pending]');
          if (pending.length > 0) {
            pending.forEach((el) => cancelAction(el.dataset.inlinePending ?? ''));
            e.stopPropagation();
          }
          return;
        }
        e.stopPropagation();
      }}
    >
      <div className="flex items-center gap-1.5 text-xs text-ink-muted">
        {project && <ProjectMonogram name={project.name} color={project.color} />}
        {project && <span className="truncate">{project.name}</span>}
        {since !== null && (
          <span className="shrink-0">
            {project ? '· ' : ''}waiting {relativeTime(since)}
          </span>
        )}
      </div>
      {kind === 'plan' && sessionId ? (
        <DecisionCard conversationId={conversationId} sessionId={sessionId} title={title} />
      ) : kind === 'question' && sessionId ? (
        <AnswerCard conversationId={conversationId} sessionId={sessionId} title={title} />
      ) : (
        <p className="text-sm text-ink-muted">
          Nothing here can be decided from a list. Open the conversation to see what it needs.
        </p>
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onOpen?.();
            void navigate(`/c/${conversationId}`);
          }}
        >
          Open conversation
        </Button>
      </div>
    </section>
  );
}
