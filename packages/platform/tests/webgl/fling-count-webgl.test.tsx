// A fling on the WebGL backend: one animation in the renderer, not a frame
// loop in the scroll engine.
import { test } from 'vitest';
import { render } from './setup';
import { countFling, expectOneAnimation } from './fling-count';

test('WebGL: a fling is one renderer animation, with no engine frame and one offset write', async ({
  annotate,
}) => {
  const counts = await countFling(render as never);
  await annotate(expectOneAnimation('WebGL', counts));
});
