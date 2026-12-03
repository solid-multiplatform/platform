# Android viewport and insets on a phone emulator

| Field   | Value                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                                                              |
| Targets | `android`                                                                                                               |
| Device  | emulator: Android phone image (Google APIs, x86_64), API 36, Pixel 7 profile (1080 by 2400, a camera cutout at the top) |
| OS      | Android 16 (API 36)                                                                                                     |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                         |
| Result  | 37 rows, 0 failed. `viewport`: pass (the values are below)                                                              |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record      |

The `viewport` row is `tests/native-device/android-viewport.mjs`. The system's side is `adb shell dumpsys window displays`: the display's size, the frame and visibility of the status bar, the navigation bar and the keyboard, and the cutout. The app's side is the probe's `viewport` step, which returns `viewport()`. For each state the two must agree per edge within one pixel, the viewport must be the display's size, and a screenshot must show the `<SafeArea>` colour filling exactly the display less the safe-area insets, with the window's colour behind every inset (a three-button navigation bar excepted: the system draws a scrim there).

What the run reported, as top right bottom left in pixels:

| Navigation   | Rotation           | System bars | Cutout    |
| ------------ | ------------------ | ----------- | --------- |
| three-button | portrait           | 136 0 126 0 | 136 0 0 0 |
| three-button | landscape          | 74 126 0 0  | 0 0 0 136 |
| three-button | landscape reversed | 74 0 0 126  | 0 136 0 0 |
| gesture      | portrait           | 136 0 63 0  | 136 0 0 0 |
| gesture      | landscape          | 74 0 63 0   | 0 0 0 136 |
| gesture      | landscape reversed | 74 0 63 0   | 0 136 0 0 |

With three buttons the navigation bar moves to the right in landscape and to the left in reversed landscape, and the cutout to the other side; with gestures the bar stays at the bottom.

The keyboard, raised in portrait: 883 px from the bottom of a window still 2400 px high, counted once (`viewport().height` did not change; `insets.ime.bottom` equalled the display height less the top of the system's keyboard frame), and zero again when closed.

Of two full runs on this code the first had one failed row, `contacts` ("worst frame gap 316.7 ms"), a frame-time measurement that passed twice when run alone straight after and in the second full run; `viewport` passed in both.

With the phone target given the television theme again (`android:windowFullscreen`), `verify --only viewport` on the same emulator fails with "no status bar".

The raw output of this run is not in the repository.
