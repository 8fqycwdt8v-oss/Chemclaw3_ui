/**
 * One icon per outcome, for the toast stack and the notification history: tone alone would say only
 * good, careful or bad, and a failed answer is not a failed calculation.
 */

import { CircleCheck, CircleHelp, CircleX, FlaskConical, OctagonAlert } from 'lucide-react';
import type { ToastKind, ToastTone } from '../state/toasts.ts';

export const KIND_ICON: Record<ToastKind, React.ReactNode> = {
  answer: <CircleCheck className="text-ok" />,
  needs_you: <CircleHelp className="text-warn" />,
  answer_failed: <CircleX className="text-danger" />,
  job_completed: <FlaskConical className="text-ok" />,
  job_failed: <OctagonAlert className="text-danger" />,
  job_ended: <FlaskConical className="text-warn" />,
};

/** What the icon says in words, for assistive tech and the history list. */
export const KIND_WORD: Record<ToastKind, string> = {
  answer: 'Answer ready',
  needs_you: 'Needs you',
  answer_failed: 'Answer failed',
  job_completed: 'Calculation finished',
  job_failed: 'Calculation failed',
  job_ended: 'Calculation ended',
};

/** A table's entry for a key that is its own, so `constructor` finds nothing. */
const own = <T,>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export const iconFor = (kind: string): React.ReactNode => own(KIND_ICON, kind);
export const wordFor = (kind: string): string => own(KIND_WORD, kind) ?? '';

export const EDGE: Record<ToastTone, string> = {
  ok: 'border-l-ok',
  warn: 'border-l-warn',
  danger: 'border-l-danger',
};
