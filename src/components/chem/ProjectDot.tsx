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
