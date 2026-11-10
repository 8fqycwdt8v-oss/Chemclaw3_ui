/**
 * A plan, decided from a list. It reads the plan itself (`GET /sessions/{id}/plan`) when opened,
 * shows the steps and the tools approving would authorise, and binds the decision to the hash it
 * displayed: the service refuses a stale one (409), and then the card shows the current plan and
 * asks again. Choosing starts the undo window (`state/inlineQueue.ts`); nothing is sent before it
 * ends. Approve stays disabled until the steps are on screen, and neither choice is ever focused
 * by default.
 */

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Loading } from '../chem/Feedback.tsx';
import { PlanItems } from '../PlanItems.tsx';
import { api } from '../../api/client.ts';
import { ApiError } from '../../api/errors.ts';
import { queryClient, useApiQuery } from '../../api/queryClient.ts';
import { useAuth } from '../../auth/AuthContext.tsx';
import { refreshActivity } from '../../state/activitySync.ts';
import { useChatStore } from '../../state/chatStore.ts';
import { clearAction, scheduleAction, type Outcome } from '../../state/inlineQueue.ts';
import { planDecisionLock } from '../../state/planDecision.ts';
import { usePlanDecisions } from '../../state/planDecisions.ts';
import { ActionOutcome, UndoLine } from './ActionStatus.tsx';
import { useBlockedReason, useQueuedAction, useStableAuth } from './useInlineAction.ts';

/** Steps shown before "Show all". */
export const STEPS_SHOWN = 5;

const planKey = (sessionId: string) => ['inline-plan', sessionId] as const;

export function DecisionCard({
  conversationId,
  sessionId,
  title,
}: {
  conversationId: string;
  sessionId: string;
  title: string;
}): React.JSX.Element {
  const auth = useStableAuth();
  const { auth: provider } = useAuth();
  const me = provider.account?.id ?? null;
  const membership = useChatStore((s) => s.conversations[conversationId]?.membership);
  // What the conversation's own transcript says the plan is: a different hash than the one read
  // here means the plan moved on since this card loaded.
  const knownHash = useChatStore((s) => {
    const last = s.conversations[conversationId]?.messages.at(-1);
    return last?.role === 'assistant' ? last.latestPlanHash : null;
  });
  const [note, setNote] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  /** The hash whose steps have been rendered; Approve waits for it to equal the plan's. */
  const [shown, setShown] = useState<string | null>(null);

  const query = useApiQuery({
    queryKey: planKey(sessionId),
    queryFn: () => api.getPlan(sessionId, auth),
    staleTime: 0,
    gcTime: 0,
  });
  const plan = query.data;
  const key = plan ? `plan:${sessionId}:${plan.plan_hash}` : null;
  const entry = useQueuedAction(key);
  const blocked = useBlockedReason(conversationId);

  // The transcript moved to another plan: read again and say so.
  const loadedHash = useRef<string | null>(null);
  useEffect(() => {
    if (!plan) return;
    if (loadedHash.current && loadedHash.current !== plan.plan_hash) {
      setNote('The plan changed since you opened this. These are the current steps.');
    }
    loadedHash.current = plan.plan_hash;
  }, [plan]);
  useEffect(() => {
    if (plan && knownHash && knownHash !== plan.plan_hash && !query.isFetching) {
      void query.refetch();
    }
    // Refetch only when the transcript's hash moves, not on every fetch state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [knownHash]);

  // A refused (stale) decision: show the plan as it is now, then offer the choice again.
  const phase = entry?.phase;
  useEffect(() => {
    if (phase !== 'changed' || !key) return;
    let live = true;
    void query.refetch().then(() => {
      if (!live) return;
      setNote(
        'The plan changed before your decision arrived, so nothing was decided. Read the current steps.',
      );
      clearAction(key);
    });
    return () => {
      live = false;
    };
    // `query` is a new object each render; the phase change is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, key]);

  if (query.isPending) return <Loading size="xs">Reading the plan…</Loading>;
  if (query.isError || !plan) {
    return (
      <div className="flex flex-col gap-2">
        <p role="alert" className="text-sm text-danger-ink">
          Could not read the plan.
        </p>
        <div>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const decided = plan.approved || Boolean(plan.decided_by) || entry?.phase === 'decided';
  const lock = planDecisionLock(plan.author, me, membership);
  const waitingFor = typeof plan.author === 'string' ? plan.author : (membership?.owner ?? null);
  const steps = all ? plan.plan : plan.plan.slice(0, STEPS_SHOWN);
  const visible = shown === plan.plan_hash && !query.isFetching;

  const choose = (approved: boolean): void => {
    scheduleAction({
      key: `plan:${sessionId}:${plan.plan_hash}`,
      chose: approved ? 'Approved' : 'Declined',
      doing: approved ? 'Approving plan' : 'Declining plan',
      conversationId,
      title,
      done: `Plan ${approved ? 'approved' : 'declined'} in ${title}.`,
      run: () => decide(sessionId, approved, plan.plan_hash, auth),
      settled: (outcome) => {
        void queryClient.invalidateQueries({ queryKey: planKey(sessionId) });
        if (outcome.phase !== 'failed') void refreshActivity(auth, { force: true });
      },
    });
  };

  const controls = (): React.JSX.Element => {
    if (decided) return <p className="text-sm font-medium">Already decided elsewhere.</p>;
    if (entry?.phase === 'pending') return <UndoLine action={entry} />;
    if (entry && entry.phase !== 'failed') {
      return (
        <div className="flex flex-col gap-1">
          <ActionOutcome action={entry} />
          {entry.phase === 'sent' && entry.chose === 'Approved' && (
            <p className="text-xs text-ink-muted">
              Approving runs nothing yet: the agent acts on your next request, and the approval is
              spent when that turn ends.
            </p>
          )}
        </div>
      );
    }
    if (lock) {
      return (
        <p className="text-sm text-ink-muted">
          {waitingFor ? `Waiting for ${waitingFor}.` : 'Waiting for the plan’s owner.'}{' '}
          <span className="text-xs">{lock}</span>
        </p>
      );
    }
    const reasonId = `${key}-why`;
    const why = blocked ?? (visible ? null : 'Read the steps before deciding.');
    return (
      <div className="flex flex-col gap-2">
        {entry?.phase === 'failed' && <ActionOutcome action={entry} />}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="success"
            size="sm"
            data-inline-first=""
            disabled={why !== null}
            aria-describedby={why ? reasonId : undefined}
            onClick={() => {
              if (entry) clearAction(entry.key);
              choose(true);
            }}
          >
            {entry?.phase === 'failed' ? 'Retry approve' : 'Approve plan'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={why !== null}
            aria-describedby={why ? reasonId : undefined}
            onClick={() => {
              if (entry) clearAction(entry.key);
              choose(false);
            }}
          >
            Decline
          </Button>
        </div>
        {why && (
          <p id={reasonId} className="text-xs text-ink-muted">
            {why}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {note && (
        <p role="status" className="text-xs text-warn-ink">
          {note}
        </p>
      )}
      {/* The ref marks the steps as rendered: Approve is enabled only for a plan that was on screen. */}
      <div
        ref={(el) => {
          if (el) setShown(plan.plan_hash);
        }}
      >
        <PlanItems todos={steps} />
        {plan.plan.length > STEPS_SHOWN && (
          <Button variant="link" size="xs" className="mt-1" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${plan.plan.length} steps`}
          </Button>
        )}
      </div>
      {plan.scope && (
        <p className="text-xs text-warn-ink">
          Approving authorises{' '}
          {plan.scope.length === 0 ? (
            'no tools beyond the read-only ones every turn has'
          ) : (
            <span className="font-mono">{plan.scope.join(' · ')}</span>
          )}
          .
        </p>
      )}
      {typeof plan.author === 'string' && plan.author !== me && (
        <p className="text-xs text-ink-muted">
          Proposed in answer to <span className="font-mono break-all">{plan.author}</span>’s
          message.
        </p>
      )}
      {controls()}
    </div>
  );
}

/** The request behind the choice, mapped to what the card says about it. */
async function decide(
  sessionId: string,
  approved: boolean,
  hash: string,
  auth: ReturnType<typeof useStableAuth>,
): Promise<Outcome> {
  try {
    await api.decidePlan(sessionId, approved, hash, auth);
    usePlanDecisions.getState().record(hash, approved);
    return { phase: 'sent' };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.kind === 'forbidden') return { phase: 'forbidden', message: err.message };
      if (err.kind === 'plan_changed') {
        // Another decision on the same plan also answers 409: read to tell them apart.
        try {
          const now = await api.getPlan(sessionId, auth);
          if (now.plan_hash === hash || now.approved || now.decided_by) {
            return { phase: 'decided' };
          }
        } catch {
          // Could not tell: treat it as changed, which re-reads and asks again.
        }
        return { phase: 'changed', message: 'The plan changed. Nothing was decided.' };
      }
      if (err.status === 410) return { phase: 'decided' };
    }
    return {
      phase: 'failed',
      message: err instanceof Error ? err.message : 'The service could not be reached.',
    };
  }
}
