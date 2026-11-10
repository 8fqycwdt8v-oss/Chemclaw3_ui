/**
 * The two plots of a result, loaded when a result that has one is drawn: they are SVG code that
 * most answers never need, so they stay out of the first load. A plot's place is held while it
 * arrives.
 */

import { lazy, Suspense } from 'react';

const Best = lazy(() =>
  import('@/components/chem/Charts').then((m) => ({ default: m.BestSoFarChart })),
);
const Pareto = lazy(() =>
  import('@/components/chem/Charts').then((m) => ({ default: m.ParetoScatter })),
);

const holder = <div aria-hidden className="h-[168px]" />;

export function BestSoFarChart(props: React.ComponentProps<typeof Best>): React.JSX.Element {
  return (
    <Suspense fallback={holder}>
      <Best {...props} />
    </Suspense>
  );
}

export function ParetoScatter(props: React.ComponentProps<typeof Pareto>): React.JSX.Element {
  return (
    <Suspense fallback={holder}>
      <Pareto {...props} />
    </Suspense>
  );
}
