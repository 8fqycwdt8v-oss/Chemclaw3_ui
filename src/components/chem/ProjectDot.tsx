/**
 * A project's colour as a dot beside its name. Decorative: the name is always written next to it,
 * so the colour never carries which project it is.
 */

import type { ProjectColor } from '../../api/projects.ts';
import { cn } from '@/lib/utils';

// Whole class names, so Tailwind sees each one.
export const PROJECT_DOT: Record<ProjectColor, string> = {
  sky: 'bg-project-sky',
  teal: 'bg-project-teal',
  amber: 'bg-project-amber',
  rose: 'bg-project-rose',
  violet: 'bg-project-violet',
  slate: 'bg-project-slate',
};

export function ProjectDot({
  color,
  className,
}: {
  color: ProjectColor;
  className?: string;
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn('size-2.5 shrink-0 rounded-full', PROJECT_DOT[color], className)}
    />
  );
}

/** Whole class names again: a tinted chip in the project's colour, text in the ordinary ink. */
const PROJECT_CHIP: Record<ProjectColor, string> = {
  sky: 'bg-project-sky/20 border-project-sky/60',
  teal: 'bg-project-teal/20 border-project-teal/60',
  amber: 'bg-project-amber/20 border-project-amber/60',
  rose: 'bg-project-rose/20 border-project-rose/60',
  violet: 'bg-project-violet/20 border-project-violet/60',
  slate: 'bg-project-slate/20 border-project-slate/60',
};

/** Two letters standing for a name: the initials of its first two words, else its first two letters. */
export function monogramOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length >= 2
      ? [...(words[0] ?? '')].slice(0, 1).concat([...(words[1] ?? '')].slice(0, 1))
      : [...(words[0] ?? '')].slice(0, 2);
  return letters.join('').toUpperCase();
}

/**
 * Who a project is, in two letters on its colour, so a long name never has to win the row. The name
 * is written wherever there is room for it, so the chip is decorative and read by nobody twice.
 */
export function ProjectMonogram({
  name,
  color,
  className,
}: {
  name: string;
  color: ProjectColor;
  className?: string;
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex h-4 min-w-5 shrink-0 items-center justify-center rounded border px-0.5 text-[9px] leading-none font-semibold tracking-tight text-ink',
        PROJECT_CHIP[color],
        className,
      )}
    >
      {monogramOf(name)}
    </span>
  );
}
