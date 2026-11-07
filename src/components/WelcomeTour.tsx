/**
 * What a new conversation shows before anything is said: a four-step tour of what the app does
 * that is easy to miss, then a few questions to start from.
 *
 * Inline rather than a modal on purpose: a dialog over first paint would sit on top of the app for
 * every person and every test that opens it, and a tour is something a chemist may reasonably want
 * to ignore. It opens once per browser (`prefsStore.welcomeSeen`), folds to a one-line link after
 * it is finished or skipped, and the link opens it again.
 */

import { useState } from 'react';
import { ArrowRight, ClipboardCheck, FlaskConical, Hexagon, Inbox, X } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { prefill } from '../state/composerEvents.ts';
import { usePrefsStore } from '../state/prefsStore.ts';

interface Step {
  icon: React.ReactNode;
  title: string;
  body: string;
  /** A place in the app the step points to. */
  link?: { to: string; label: string };
}

/** Each step is about something the app does today; none promises a feature that is not there. */
export const TOUR_STEPS: readonly Step[] = [
  {
    icon: <FlaskConical />,
    title: 'Ask the way you would ask a colleague',
    body: 'Describe the reaction or the problem in your own words. Chemclaw chooses which tools to use, so you do not need to know their names.',
  },
  {
    icon: <Hexagon />,
    title: 'Bring a structure into the question',
    body: 'Draw a molecule or paste a SMILES string and it becomes part of what you ask. Structures in an answer can be drawn and reused.',
  },
  {
    icon: <ClipboardCheck />,
    title: 'Long work starts with a plan',
    body: 'Before a calculation runs, you get a plan to read and approve. Approved runs continue in the background while you work on something else.',
  },
  {
    icon: <Inbox />,
    title: 'Find what is waiting for you',
    body: 'The activity board lists what needs your answer and what finished while you were away. Results that need a second look wait in the review queue.',
    link: { to: '/activity', label: 'Open the activity board' },
  },
];

/** Questions to start from; each fills the box for the person to change, and nothing is sent. */
export const STARTERS: readonly string[] = [
  'What conditions have been reported for a Suzuki coupling of a heteroaryl chloride?',
  'What do we already know about this compound?',
  'Compare solvents for crystallising this compound.',
  'Plan a small base and solvent screen for an amide coupling.',
];

export function WelcomeTour(): React.JSX.Element {
  const seen = usePrefsStore((s) => s.welcomeSeen);
  const setSeen = usePrefsStore((s) => s.setWelcomeSeen);
  const [reopened, setReopened] = useState(false);
  const [index, setIndex] = useState(0);
  const open = !seen || reopened;
  const last = TOUR_STEPS.length - 1;
  const step = TOUR_STEPS[index] ?? TOUR_STEPS[0]!;

  const close = (): void => {
    setSeen(true);
    setReopened(false);
    setIndex(0);
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center gap-6 px-6 py-14 text-center">
      <div>
        <div
          aria-hidden
          className="mx-auto mb-4 flex size-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-raised text-brand shadow-xs"
        >
          <FlaskConical className="size-5" />
        </div>
        <h2 className="text-lg font-semibold tracking-tight">Chemclaw</h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-ink-muted">
          Process &amp; analytical development assistant. Ask about a reaction, a property, or what
          to run next.
        </p>
      </div>

      {open && (
        <section
          aria-label="Welcome tour"
          className="w-full rounded-xl border border-border-subtle bg-surface-raised p-4 text-left shadow-sm"
        >
          <div className="flex items-start gap-3">
            <div
              aria-hidden
              className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand-ink [&_svg]:size-4.5"
            >
              {step.icon}
            </div>
            {/* Polite: a step change is read once, without moving focus off the button just used. */}
            <div className="min-w-0 flex-1" aria-live="polite" aria-atomic="true">
              <p className="text-2xs font-medium tracking-wide text-ink-subtle uppercase">
                {index + 1} of {TOUR_STEPS.length}
              </p>
              <h3 className="mt-0.5 text-sm font-semibold">{step.title}</h3>
              <p className="mt-1 text-sm text-ink-muted">{step.body}</p>
              {step.link && (
                <Link
                  to={step.link.to}
                  onClick={close}
                  className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand-ink underline underline-offset-2"
                >
                  {step.link.label}
                  <ArrowRight aria-hidden className="size-3.5" />
                </Link>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Close the welcome tour"
              onClick={close}
            >
              <X />
            </Button>
          </div>

          <div className="mt-4 flex items-center justify-between gap-3">
            <div aria-hidden className="flex gap-1.5">
              {TOUR_STEPS.map((s, i) => (
                <span
                  key={s.title}
                  className={
                    i === index
                      ? 'h-1 w-6 rounded-full bg-brand'
                      : 'h-1 w-3 rounded-full bg-border-strong'
                  }
                />
              ))}
            </div>
            <div className="flex gap-2">
              {index > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setIndex(index - 1)}>
                  Back
                </Button>
              )}
              {index < last ? (
                <Button size="sm" onClick={() => setIndex(index + 1)}>
                  Next
                </Button>
              ) : (
                <Button size="sm" onClick={close}>
                  Got it
                </Button>
              )}
            </div>
          </div>
        </section>
      )}

      <div className="w-full">
        <p className="mb-2 text-xs font-medium tracking-wide text-ink-subtle uppercase">
          Or start from a question
        </p>
        <ul aria-label="Example questions" className="flex flex-col gap-2">
          {STARTERS.map((q) => (
            <li key={q}>
              <button
                type="button"
                onClick={() => prefill(q)}
                className="focus-ring tap-target-coarse w-full rounded-lg border border-border-subtle bg-surface-raised px-3 py-2 text-left text-sm text-ink shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-sunken"
              >
                {q}
              </button>
            </li>
          ))}
        </ul>
        {!open && (
          <Button
            variant="link"
            size="sm"
            className="mt-3"
            onClick={() => {
              setIndex(0);
              setReopened(true);
            }}
          >
            Take the quick tour
          </Button>
        )}
      </div>
    </div>
  );
}
