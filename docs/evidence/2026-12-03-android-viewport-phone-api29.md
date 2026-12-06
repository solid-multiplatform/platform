# Android viewport and insets on an Android 10 phone emulator

| Field   | Value                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------------------------------ |
| Date    | 2026-12-03                                                                                                         |
| Targets | `android`                                                                                                          |
| Device  | emulator: Android phone image (default, x86_64), API 29, Pixel 4 profile (1080 by 2280, no cutout)                 |
| OS      | Android 10 (API 29)                                                                                                |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone --only viewport`                    |
| Result  | 1 row, 0 failed. `viewport`: pass (the values are below)                                                           |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record |

The same check as [the API 36 run](2026-12-03-android-viewport-phone.md), run alone. On Android 10 the system's side is the stable and content frames of `adb shell dumpsys window displays` (`mStable`, `mContent`): its list of inset sources is not kept up to date.

What the run reported, as top right bottom left in pixels:

| Navigation   | Rotation           | System bars |
| ------------ | ------------------ | ----------- |
| gesture      | portrait           | 66 0 44 0   |
| gesture      | landscape          | 66 0 44 0   |
| gesture      | landscape reversed | 66 0 44 0   |
| three-button | portrait           | 66 0 132 0  |
| three-button | landscape          | 66 132 0 0  |
| three-button | landscape reversed | 66 0 0 132  |

The keyboard, raised in portrait: 912 px from the bottom of a window still 2280 px high, counted once, and zero again when closed.

With `hosts/nativescript/viewport.mjs` as it was before (insets read only from Android 11), the same command on the same emulator fails with "safeArea 0 0 0 0, system 66 0 44 0".

Only the `viewport` check was run on this image; the services were not.

The raw output of this run is not in the repository.
