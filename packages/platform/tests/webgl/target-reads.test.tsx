// core-engine-04: an element's animatable prop reads the value it is heading
// to (its target), not the backend's live value, on every backend. A transition
// or an animate() run must not change what layout, navigation or an app reads
// back while the motion plays. The live value stays on node.lng, where each
// backend defines it: WebGL and Canvas interpolate it, the Roku compositor
// keeps the start value until the animation stops.
import { expect, test } from 'vitest';
import {
  createRenderer,
  setRendererFactory,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain as CanvasRendererMain,
} from '@solid-multiplatform/renderer/canvas';
import { rokuLikeProduction } from '../verify/backends';

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

async function readsTargets(backend: string) {
  const { render } = createRenderer();
  let node!: ElementNode;
  const dispose = render(() => (
    <view
      ref={node}
      x={0}
      y={0}
      width={50}
      height={50}
      color={0x4fb3ffff}
      transition={{ x: { duration: 200 } }}
    />
  ));
  try {
    await nextFrame();
    const live = () => (node.lng as unknown as { x: number }).x;
    expect(live()).toBe(0);

    node.x = 100;
    expect(node.x, `${backend}: a transitioned write reads its target`).toBe(
      100,
    );
    expect(live(), `${backend}: the backend has not moved yet`).toBeLessThan(
      100,
    );

    node.animate({ x: 300 }, { duration: 200 }).start();
    expect(node.x, `${backend}: an animate() run reads its end value`).toBe(
      300,
    );
  } finally {
    dispose();
    // As examples/shared/app.tsx: the host owns its scene nodes.
    if (node.parent) {
      node.parent.removeChild(node);
      node.destroy();
    }
  }
}

test('WebGL: a node in a transition reads its target at once', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  setRendererFactory(undefined);
  await readsTargets('WebGL');
});

test('Canvas: a node in a transition reads its target at once', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  // The Canvas 2D renderer, as canvasHost (src/hosts/canvas.ts) builds it.
  setRendererFactory(
    (_settings, surface) =>
      new CanvasRendererMain(
        {
          appWidth: 640,
          appHeight: 360,
          numImageWorkers: 0,
          renderEngine: CanvasRenderer,
          fontEngines: [CanvasTextRenderer],
        },
        surface as HTMLElement,
      ) as never,
  );
  try {
    await readsTargets('Canvas');
  } finally {
    setRendererFactory(undefined);
  }
});

test('SceneGraph: a node in a transition reads its target at once', async () => {
  // With the production native-motion host: the compositor keeps the start
  // value on the node while it animates.
  const scene = rokuLikeProduction();
  setRendererFactory(() => scene);
  try {
    await readsTargets('SceneGraph');
  } finally {
    scene.destroy();
    setRendererFactory(undefined);
  }
});
