/**
 * The smoke tour (design 7.5): every route's sample path, in the order of
 * the route table, then every built lab the samples do not open. Each visit
 * opens the route, waits for the scene to be still, records what is on
 * screen, checks that the route opened with its focus on something that can
 * be seen, audits the scene for overflow (no finding, and no text the
 * backend left unmeasured: the durable form of test-apps-07), and asks for a
 * screenshot.
 */
import { labs } from '../../labs/catalog';
import type { RouteDef } from '../../routes';
import type { Step, Tour, TourCase } from '../tour';

/** One visit: open, settle, look, audit, picture. */
export const visit = (name: string, path: string, route: string): TourCase => ({
  name,
  steps: [
    { do: 'go', route: path },
    { do: 'waitIdle' },
    { do: 'snapshot' },
    { do: 'expect', route, focusVisible: true },
    { do: 'audit' },
    { do: 'expect', findings: 0, textUnmeasured: 0 },
    { do: 'mark', name: 'smoke-' + name },
  ] satisfies Step[],
});

/** The paths the tour opens: the samples, then the other built labs. */
export function smokeCases(routes: readonly RouteDef[]): TourCase[] {
  const cases = routes.map((route) =>
    visit(String(route.id), route.sample, String(route.id)),
  );
  const lab = routes.find((route) => route.id === 'lab');
  if (lab === undefined) return cases;
  for (const entry of labs) {
    const path = '/lab/' + entry.id;
    if (entry.arrives !== undefined || path === lab.sample) continue;
    cases.push(visit('lab-' + entry.id, path, 'lab'));
  }
  return cases;
}

export const smoke: Tour = {
  name: 'smoke',
  cases: (_params, routes) => smokeCases(routes),
};
