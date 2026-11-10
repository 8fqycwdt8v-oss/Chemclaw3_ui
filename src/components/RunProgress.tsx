/**
 * A thin line under a running calculation. The service reports no fraction for a run (`/activity`
 * names a run's start, kind and plan step and nothing more), so this is an indeterminate bar:
 * movement that says "still going", never a percentage nobody computed. Static for a person who
 * asks for less motion.
 */

export function RunProgress({ className }: { className?: string }): React.JSX.Element {
  return (
    <span
      role="progressbar"
      aria-label="Calculation running"
      className={`relative mt-1 block h-0.5 overflow-hidden rounded-full bg-border-subtle ${className ?? ''}`}
    >
      <span className="run-progress absolute inset-y-0 w-1/3 rounded-full bg-brand motion-reduce:inset-x-0 motion-reduce:w-full motion-reduce:opacity-40" />
    </span>
  );
}
