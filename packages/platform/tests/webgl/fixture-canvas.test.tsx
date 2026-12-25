import { test } from 'vitest';
import { startApp } from '../../src/host';
import { canvasHost } from '../../src/hosts/canvas';
import { Fixture } from '../../examples/shared/app';
import { verifySharedFixture } from './shared-fixture';
test('Canvas mounts, updates, reorders, focuses and disposes shared JSX', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  await verifySharedFixture(
    () =>
      startApp(
        canvasHost({ pointer: false }),
        () => <Fixture root={() => {}} />,
        { renderer: { appWidth: 640, appHeight: 240, numImageWorkers: 0 } },
      ) as () => void,
  );
});
