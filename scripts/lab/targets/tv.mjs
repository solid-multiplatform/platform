// The Android TV emulator: smp-tv-36 (1080p, API 36 Android TV, D-pad) on
// emulator-5602.
import { androidTarget, unsupported } from '../lib/android.mjs';

const fixed = 'the TV display is fixed: no rotation, cutout or navigation bar';

export default androidTarget('tv', {
  rotate: unsupported('rotate', fixed),
  cutout: unsupported('cutout', fixed),
  nav: unsupported('nav', fixed),
});
