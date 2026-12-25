// Builds the on-device launch beacon test app (tests/roku-device/launch-app.tsx).
import { rokuConfig } from '@solid-multiplatform/platform/roku/preset';
export default rokuConfig({
  title: 'Solid Launch',
  entry: '../../tests/roku-device/launch-app.tsx',
});
