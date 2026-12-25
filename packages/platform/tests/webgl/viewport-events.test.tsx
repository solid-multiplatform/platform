/**
 * The scene contract's viewport events on the WebGL backend, built as apps
 * build it (vitest.webgl.config.ts defines `__emitBoundsEvents__` false):
 * `inViewport` and `outOfViewport` are always on, one per change of a
 * node into or out of the viewport, and a node without a listener costs no
 * event. 1.10's `renderable` event stays behind the flag.
 */
import { afterEach, expect, test } from 'vitest';
import { RendererMain } from '@solid-multiplatform/renderer';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { settle, target } from './conformance-harness';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function start() {
  const renderer = new RendererMain(
    { appWidth: 1920, appHeight: 1080 },
    target(),
  );
  cleanups.push(() => renderer.destroy());
  // Every viewport event the frame queues, by node.
  const queued: { node: unknown; name: string }[] = [];
  const queue = renderer.events.queue.bind(renderer.events);
  renderer.events.queue = (node, name, data) => {
    if (name === 'inViewport' || name === 'outOfViewport')
      queued.push({ node, name });
    queue(node, name, data);
  };
  const box = (x: number) =>
    renderer.createNode({
      x,
      y: 100,
      w: 100,
      h: 100,
      color: 0xffffffff,
      parent: renderer.root,
    }) as unknown as SceneNode;
  return { renderer, queued, box };
}

test('a listener hears one event per change into or out of the viewport', async () => {
  const { box } = start();
  const node = box(100);
  const heard: string[] = [];
  node.on('inViewport', (_target, data) =>
    heard.push(`in ${data.previous}>${data.current}`),
  );
  node.on('outOfViewport', (_target, data) =>
    heard.push(`out ${data.previous}>${data.current}`),
  );
  await settle();
  expect(heard).toEqual(['in 0>8']);
  node.x = 50000;
  await settle();
  // Still out, moved further: no change.
  node.x = 60000;
  await settle();
  expect(heard).toEqual(['in 0>8', 'out 8>2']);
  node.x = 100;
  await settle();
  // Still in, moved inside the viewport: no change.
  node.x = 400;
  await settle();
  expect(heard).toEqual(['in 0>8', 'out 8>2', 'in 2>8']);
  // Into the bounds margin (WebGL's is 100 on the right) is out of the
  // viewport too.
  node.x = 1950;
  await settle();
  expect(heard).toEqual(['in 0>8', 'out 8>2', 'in 2>8', 'out 8>4']);
});

test('a node without a viewport listener queues no event', async () => {
  const { box, queued } = start();
  const quiet = box(100);
  // Listens to something else.
  quiet.on('loaded', () => {});
  await settle();
  quiet.x = 50000;
  await settle();
  quiet.x = 100;
  await settle();
  expect(queued).toEqual([]);
  // The same moves with a listener are queued: the spy sees them.
  const loud = box(100);
  loud.on('outOfViewport', () => {});
  await settle();
  loud.x = 50000;
  await settle();
  loud.x = 100;
  await settle();
  expect(queued).toEqual([{ node: loud, name: 'outOfViewport' }]);
});

test('the renderable event stays behind __emitBoundsEvents__', async () => {
  const { box } = start();
  const node = box(100);
  let renderable = 0;
  node.on('renderable', () => renderable++);
  await settle();
  node.x = 50000;
  await settle();
  expect(renderable).toBe(0);
});
