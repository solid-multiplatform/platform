// A fling on the WebGL backend: one animation in the renderer, not a frame
// loop in the scroll engine.
import { expect, test } from 'vitest';
import { render } from './setup';
import { countFling, expectOneAnimation } from './fling-count';

test('WebGL: a fling is one renderer animation, with no engine frame and one offset write', async ({
  annotate,
}) => {
  const counts = await countFling(render as never);
  await annotate(expectOneAnimation('WebGL', counts));
});

test('WebGL: the scroll engine schedules no frames for an edge bounce', async ({
  annotate,
}) => {
  const { stepped, driven } = await countFling(render as never, 1200);
  expect(stepped.rest).toBe(200);
  expect(driven.rest).toBe(stepped.rest);
  expect(stepped.engineFrames).toBeGreaterThan(10);
  expect(driven.engineFrames).toBe(0);
  expect(driven.offsetWrites).toBe(1);
  await annotate(`WebGL edge bounce: ${JSON.stringify({ stepped, driven })}`);
});
