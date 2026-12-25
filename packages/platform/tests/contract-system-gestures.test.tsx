// Leaving a screen edge's swipe to the app: the registered nodes' drawn
// rects go to the host's `systemGestures` port when the scene settles, only
// when they changed, and nothing at all happens on a host without the port.
import * as v from 'vitest';
import { Show, createSignal } from 'solid-js';
import type * as lng from '@solid-multiplatform/platform';
import type { Rect } from '../src/sdk/input.js';
import { installServices, serviceAvailable } from '../src/sdk/registry.js';
import { excludeSystemGestures } from '../src/sdk/systemGestures.js';
import { renderer, waitForUpdate } from './setup.js';

const scene = renderer.renderer as unknown as {
  on(event: string, listener: () => void): void;
  emit(event: string, data: unknown): void;
};
const idle = () => scene.emit('idle', {});

let dispose: (() => void) | undefined;
let uninstall: (() => void) | undefined;
v.afterEach(() => {
  dispose?.();
  dispose = undefined;
  uninstall?.();
  uninstall = undefined;
  v.vi.restoreAllMocks();
});

async function mountSlider(): Promise<lng.ElementNode> {
  let slider!: lng.ElementNode;
  dispose = renderer.render(() => (
    <view ref={slider} x={0} y={400} width={300} height={200} />
  ));
  await waitForUpdate();
  return slider;
}

// First: once a registration with the service has added the renderer
// listener, it stays for the renderer's life.
v.it(
  'without the service, registering adds no listener and calls nothing',
  async () => {
    v.expect(serviceAvailable('systemGestures')).toBe('unavailable');
    const on = v.vi.spyOn(scene, 'on');
    const slider = await mountSlider();
    const release = excludeSystemGestures(() => slider);
    idle();
    release();
    v.expect(on).not.toHaveBeenCalled();
  },
);

v.it(
  'sends the drawn rect once, again when it moves, and none when released',
  async () => {
    const sent: (readonly Rect[])[] = [];
    uninstall = installServices({
      systemGestures: { exclude: (rects) => sent.push(rects) },
    });
    const slider = await mountSlider();
    const release = excludeSystemGestures(() => slider);
    v.expect(sent).toEqual([[{ x: 0, y: 400, width: 300, height: 200 }]]);
    // The scene settling with the rect where it was sends nothing.
    idle();
    idle();
    v.expect(sent).toHaveLength(1);
    slider.x = 40;
    await waitForUpdate();
    idle();
    v.expect(sent.at(-1)).toEqual([{ x: 40, y: 400, width: 300, height: 200 }]);
    v.expect(sent).toHaveLength(2);
    release();
    v.expect(sent.at(-1)).toEqual([]);
    // Released twice is released once; the listener stays and does nothing.
    release();
    idle();
    v.expect(sent).toHaveLength(3);
  },
);

v.it(
  'a node taken out of the scene gives its edge back while still registered',
  async () => {
    const sent: (readonly Rect[])[] = [];
    uninstall = installServices({
      systemGestures: { exclude: (rects) => sent.push(rects) },
    });
    const [shown, setShown] = createSignal(true);
    let slider: lng.ElementNode | undefined;
    dispose = renderer.render(() => (
      <Show when={shown()}>
        <view ref={slider} x={0} y={400} width={300} height={200} />
      </Show>
    ));
    await waitForUpdate();
    // Registered by a screen around the slider, not by the slider itself.
    const release = excludeSystemGestures(() => slider);
    v.expect(sent).toEqual([[{ x: 0, y: 400, width: 300, height: 200 }]]);
    setShown(false);
    await waitForUpdate();
    idle();
    // The removed node keeps its parent and its last bounds: before, its
    // rect stayed excluded and Back did not work over the empty edge.
    v.expect(sent.at(-1)).toEqual([]);
    setShown(true);
    await waitForUpdate();
    idle();
    v.expect(sent.at(-1)).toEqual([{ x: 0, y: 400, width: 300, height: 200 }]);
    release();
    v.expect(sent.at(-1)).toEqual([]);
  },
);

v.it('a node not drawn yet counts from its first settled frame', async () => {
  const sent: (readonly Rect[])[] = [];
  uninstall = installServices({
    systemGestures: { exclude: (rects) => sent.push(rects) },
  });
  let slider: lng.ElementNode | undefined;
  const release = excludeSystemGestures(() => slider);
  v.expect(sent).toEqual([]);
  slider = await mountSlider();
  idle();
  v.expect(sent).toEqual([[{ x: 0, y: 400, width: 300, height: 200 }]]);
  release();
  v.expect(sent.at(-1)).toEqual([]);
});
