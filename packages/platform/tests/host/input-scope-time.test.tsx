// A host's event times reach the scene's pointer sink as `Point.time` (the
// Android host stamps every press sample with its MotionEvent's time), and a
// sink that reads no time works as before.
import { expect, test, vi } from 'vitest';
import { Config, type ElementNode } from '@solid-multiplatform/platform';
import {
  startApp,
  type HostContext,
  type HostDefinition,
} from '@solid-multiplatform/platform/host';
import { domHost } from '@solid-multiplatform/platform/host/dom';
import {
  createInputScope,
  type Point,
  type PointerSink,
} from '../../src/sdk/input.js';

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
globalThis.MutationObserver = class {
  observe() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
} as unknown as typeof MutationObserver;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof window.matchMedia;
Config.domRendererEnabled = true;

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test('createInputScope hands the sink the point the host sampled, time included', () => {
  const seen: [string, number, Point][] = [];
  const sink: PointerSink = {
    down(id, point) {
      seen.push(['down', id, { ...point }]);
      return true;
    },
    move(id, point) {
      seen.push(['move', id, { ...point }]);
    },
    up(id, point) {
      seen.push(['up', id, { ...point }]);
    },
    cancel() {},
    cancelAll() {},
    leave() {},
    wheel: () => false,
  };
  const scope = createInputScope();
  scope.connect(sink);
  const sample = { x: 1, y: 2, time: 1000.5 };
  expect(scope.down(4, sample)).toBe(true);
  sample.y = 6;
  sample.time = 1008.5;
  scope.move(4, sample, false);
  scope.up(4, { x: 1, y: 6, time: 1012 });
  scope.move(-1, { x: 3, y: 3 });
  expect(seen).toEqual([
    ['down', 4, { x: 1, y: 2, time: 1000.5 }],
    ['move', 4, { x: 1, y: 6, time: 1008.5 }],
    ['up', 4, { x: 1, y: 6, time: 1012 }],
    ['move', -1, { x: 3, y: 3 }],
  ]);
});

test('the scene pointer takes a timed press as it takes an untimed one', async () => {
  const scope = createInputScope();
  const onEnter = vi.fn();
  let tile!: ElementNode;
  const root = document.body.appendChild(document.createElement('div'));
  const base = domHost({ root, pointer: false, semantics: false });
  const host: HostDefinition<HTMLElement> = {
    target: base.target,
    launch: (run) =>
      base.launch((context: HostContext<HTMLElement>) =>
        run({ ...context, pointer: scope }),
      ),
  };
  const stop = startApp(
    host,
    () => (
      <view width={1280} height={720}>
        <view
          ref={tile}
          x={100}
          y={100}
          width={200}
          height={100}
          onEnter={onEnter}
        />
      </view>
    ),
    { renderer: { appWidth: 1280, appHeight: 720 } },
  ) as () => void;
  await tick();
  expect(scope.down(0, { x: 150, y: 150, time: 500 })).toBe(true);
  scope.move(0, { x: 151, y: 150, time: 508 }, false);
  scope.up(0, { x: 151, y: 150, time: 516 });
  scope.down(0, { x: 150, y: 150 });
  scope.up(0, { x: 150, y: 150 });
  await tick();
  expect(onEnter).toHaveBeenCalledTimes(2);
  expect(tile.states.has('$pressed')).toBe(false);
  stop();
  root.remove();
});
