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

/** The icon for a kind, or none for a kind this build does not know. */
export const iconFor = (kind: string): React.ReactNode =>
  Object.hasOwn(KIND_ICON, kind) ? KIND_ICON[kind as ToastKind] : null;

/** The words for a kind, or none for a kind this build does not know. */
export const wordFor = (kind: string): string =>
  Object.hasOwn(KIND_WORD, kind) ? KIND_WORD[kind as ToastKind] : '';

export const EDGE: Record<ToastTone, string> = {
  ok: 'border-l-ok',
  warn: 'border-l-warn',
  danger: 'border-l-danger',
};
