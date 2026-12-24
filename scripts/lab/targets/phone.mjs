// The Android phone emulator: smp-phone-36 (Pixel 7, API 36 Google APIs,
// gesture navigation, a punch-hole cutout) on emulator-5600.
import { androidTarget, phoneSettings, PROFILES } from '../lib/android.mjs';

export default androidTarget('phone', phoneSettings(PROFILES.phone));
