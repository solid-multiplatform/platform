// The production-strip fixture (scripts/lab/checks/prod-strip.mjs): an app
// built the way the CLI's web template builds one, whose layout overflows
// on purpose. A production bundle of it must not contain the development
// overflow audit.
import { createRenderer } from '@solid-multiplatform/platform';

const { render } = createRenderer({ appWidth: 1280, appHeight: 720 }, 'app');

render(() => (
  <view width={300} height={100} clipping color={0x202020ff}>
    <view display="flex" gap={20}>
      <text>prod-strip fixture: this label overflows its clip</text>
      <view width={400} height={60} color={0x3060c0ff} onEnter={() => true} />
    </view>
  </view>
));
