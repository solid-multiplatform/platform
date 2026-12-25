/**
 * The smoke tour (design 7.5): every route's sample path, in the order of
 * the route table. Each visit opens the route, waits for the scene to be
 * still, records what is on screen, checks that the route opened with its
 * focus on something that can be seen, and asks for a screenshot.
 */
import type { Tour } from '../tour';

export const smoke: Tour = {
  name: 'smoke',
  cases: (_params, routes) =>
    routes.map((route) => ({
      name: route.id,
      steps: [
        { do: 'go', route: route.sample },
        { do: 'waitIdle' },
        { do: 'snapshot' },
        { do: 'expect', route: route.id, focusVisible: true },
        { do: 'mark', name: 'smoke-' + route.id },
      ],
    })),
};
