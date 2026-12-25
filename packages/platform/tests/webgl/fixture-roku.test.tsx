// The shared fixture on the Roku SceneGraph backend, with the host a Roku app
// builds (createRokuMotionHost): x, y and alpha on the render thread.
import { test } from 'vitest';
import { setRendererFactory } from '@solid-multiplatform/platform';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { createRokuMotionHost } from '../../hosts/roku/native-motion';
import { createElement } from './scenegraph-sdk/nodes';
import { verifySharedFixture } from './shared-fixture';
test('SceneGraph mounts, updates, reorders, focuses and disposes shared JSX', async () => {
  const scene = new SceneGraphRenderer(
    {},
    createElement('group'),
    createRokuMotionHost(),
  );
  setRendererFactory(() => scene);
  try {
    await verifySharedFixture();
  } finally {
    scene.destroy();
    setRendererFactory(undefined);
  }
});
