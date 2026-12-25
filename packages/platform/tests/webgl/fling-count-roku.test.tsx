// A fling on the Roku SceneGraph backend, on the in-browser fake of the Roku
// SDK, with the host a Roku app builds (createRokuMotionHost): one animation
// in the renderer, on the render thread, not a frame loop in the scroll engine.
import { test } from 'vitest';
import {
  createRenderer,
  setRendererFactory,
} from '@solid-multiplatform/platform';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { createRokuMotionHost } from '../../hosts/roku/native-motion';
import { createElement } from './scenegraph-sdk/nodes';
import { countFling, expectOneAnimation } from './fling-count';

test('SceneGraph: a fling is one renderer animation, with no engine frame and one offset write', async ({
  annotate,
}) => {
  const scene = new SceneGraphRenderer(
    {},
    createElement('group'),
    createRokuMotionHost(),
  );
  setRendererFactory(() => scene);
  try {
    const counts = await countFling(createRenderer().render as never);
    await annotate(expectOneAnimation('SceneGraph', counts));
  } finally {
    scene.destroy();
    setRendererFactory(undefined);
  }
});
