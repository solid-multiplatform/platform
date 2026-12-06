# Android TV viewport on a TV emulator

| Field   | Value                                                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-02                                                                                                                                                     |
| Targets | `android-tv`                                                                                                                                                   |
| Device  | emulator: Android TV image (`system-images;android-36;android-tv;x86_64`), 1920x1080 at density 320                                                            |
| OS      | Android API 36                                                                                                                                                 |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form tv --shared`                                                                          |
| Result  | 37 rows, 0 failed. The `viewport` row: the scene's 1920x1080 design at 1 pixel a unit on a 1920x1080 display, safe area 0,0,0,0                                |
| Source  | The pull request that added the `viewport` probe step and the Android TV viewport binding (`hosts/nativescript/tv-viewport.mjs`), which quotes the run's table |

The `viewport` row compares what the host published with `wm size` and with the visible `statusBars`, `navigationBars` and `captionBar` sources in `dumpsys window`. This image reports none, so the expected safe area is zero on every edge; the host adds no margin of its own.

What this run cannot show: a zero safe area and a scale of 1 are also the viewport's defaults, so the row would read the same from a host that did not bind it. This image ignores `wm size` overrides, so a display whose scale differs from 1 could not be produced. The unit test `packages/platform/tests/native/tv-viewport.test.mjs` is the check that fails without the binding.

An earlier run on the same day without `--shared` (38 rows) passed the `viewport` row too; its two failures were `connectivity` and its restore, because `svc data` fails on this image, which has no mobile data.

The raw output of these runs is not in the repository.
