// Builds the on-device Audio Guide test app (tests/roku-device/a11y-app.tsx).
import { rokuConfig } from '@solid-multiplatform/platform/roku/preset';
export default rokuConfig({
  title: 'Solid A11y',
  entry: '../../tests/roku-device/a11y-app.tsx',
});
