/**
 * The questions a workflow holds open for this person in one conversation (`GET /pending`, which
 * the service filters to what the caller may answer), each answerable from here. The payload is
 * the review queue's convention: a number when the text parses as one, the text otherwise. The
 * answer is not sent at once: the undo window runs first (`state/inlineQueue.ts`). A question the
 * list no longer shows was answered or withdrawn elsewhere.
 */

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Loading } from '../chem/Feedback.tsx';
import { api } from '../../api/client.ts';
import { ApiError } from '../../api/errors.ts';
import { useApiQuery } from '../../api/queryClient.ts';
import type { PendingRequest } from '../../api/client.ts';
import { refreshActivity } from '../../state/activitySync.ts';
import { clearAction, scheduleAction, type Outcome } from '../../state/inlineQueue.ts';
import { useKnownJobs } from '../../state/knownJobs.ts';
import { relativeTime } from '../../lib/format.ts';
import { ActionOutcome, UndoLine } from './ActionStatus.tsx';
import { useBlockedReason, useQueuedAction, useStableAuth } from './useInlineAction.ts';

const MAX_SHOWN = 3;

/** A number when the text parses as one: a yield typed as "82" is not the string "82". */
export function answerPayload(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const parsed = Number(trimmed);
  return { value: trimmed !== '' && Number.isFinite(parsed) ? parsed : trimmed };
}

function Question({
  request,
  conversationId,
  title,
  blocked,
}: {
  request: PendingRequest;
  conversationId: string;
  title: string;
  blocked: string | null;
}): React.JSX.Element {
  const auth = useStableAuth();
  const key = `pending:${request.request_id}`;
  const entry = useQueuedAction(key);
  const [text, setText] = useState('');
  const open = !entry || entry.phase === 'failed';
  const asked = request.created_at ? Date.parse(request.created_at) : NaN;
  const inputId = `${key}-input`;
  const whyId = `${key}-why`;

  const send = (): void => {
    const payload = answerPayload(text);
    if (entry) clearAction(key);
    scheduleAction({
      key,
      chose: 'Answered',
      doing: 'Answering question',
      conversationId,
      title,
      done: `Answer sent in ${title}.`,
      run: () => answer(request.request_id, payload, auth),
      settled: (outcome) => {
        if (outcome.phase !== 'failed') {
          useKnownJobs.getState().noteAwaitingRequest(request.request_id, null, false);
          void refreshActivity(auth, { force: true });
        }
      },
    });
  };

  return (
    <li className="flex flex-col gap-2">
      <p className="text-sm font-medium">{request.subject}</p>
      {request.rationale && <p className="text-sm text-ink-muted">{request.rationale}</p>}
      <p className="text-xs text-ink-subtle">
        {[
          request.requested_by ? `Asked by ${request.requested_by}` : null,
          Number.isFinite(asked) ? relativeTime(asked) : null,
          request.kind,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {open ? (
        <>
          {entry?.phase === 'failed' && <ActionOutcome action={entry} />}
          <label htmlFor={inputId} className="text-xs text-ink-muted">
            Your answer
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id={inputId}
              data-inline-first=""
              value={text}
              disabled={blocked !== null}
              onChange={(e) => setText(e.target.value)}
              // Enter does not send: the choice is the button's, never a stray key.
              onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
              aria-describedby={blocked ? whyId : undefined}
              className="focus-ring min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface px-2.5 py-1.5 text-sm"
            />
            <Button
              size="sm"
              disabled={!text.trim() || blocked !== null}
              aria-describedby={blocked ? whyId : undefined}
              onClick={send}
            >
              {entry?.phase === 'failed' ? 'Retry answer' : 'Answer'}
            </Button>
          </div>
          {blocked && (
            <p id={whyId} className="text-xs text-ink-muted">
              {blocked}
            </p>
          )}
        </>
      ) : entry.phase === 'pending' ? (
        <>
          <p className="text-sm text-ink-muted">“{text}”</p>
          <UndoLine action={entry} />
        </>
      ) : (
        <ActionOutcome action={entry} />
      )}
    </li>
  );
}

async function answer(
  requestId: string,
  payload: Record<string, unknown>,
  auth: ReturnType<typeof useStableAuth>,
): Promise<Outcome> {
  try {
    await api.answerPendingRequest(requestId, payload, auth);
    return { phase: 'sent' };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 409 || err.status === 404 || err.status === 410) {
        return { phase: 'decided' };
      }
      if (err.kind === 'forbidden') return { phase: 'forbidden', message: err.message };
    }
    return {
      phase: 'failed',
      message: err instanceof Error ? err.message : 'The service could not be reached.',
    };
  }
}

export function AnswerCard({
  conversationId,
  sessionId,
  title,
}: {
  conversationId: string;
  sessionId: string;
  title: string;
}): React.JSX.Element {
  const auth = useStableAuth();
  const blocked = useBlockedReason(conversationId);
  const query = useApiQuery({
    queryKey: ['inline-pending', sessionId],
    queryFn: () => api.listPendingRequests(auth),
    staleTime: 0,
    gcTime: 0,
  });
  if (query.isPending) return <Loading size="xs">Reading the question…</Loading>;
  if (query.isError || !query.data) {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-sm text-danger-ink">
          Could not read what is waiting.
        </p>
        <div>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }
  const waiting = query.data.requests?.filter(
    (r) => r.session_id === sessionId && r.state === 'waiting',
  );
  if (!waiting || waiting.length === 0) {
    return (
      <p className="text-sm text-ink-muted">
        Nothing here is waiting on your answer. It may be routed to someone else, or already
        answered.
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-4">
      {waiting.slice(0, MAX_SHOWN).map((r) => (
        <Question
          key={r.request_id}
          request={r}
          conversationId={conversationId}
          title={title}
          blocked={blocked}
        />
      ))}
      {waiting.length > MAX_SHOWN && (
        <li className="text-xs text-ink-muted">
          {waiting.length - MAX_SHOWN} more waiting. Open the conversation to see them.
        </li>
      )}
    </ul>
  );
}
