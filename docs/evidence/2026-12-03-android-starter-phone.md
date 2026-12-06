# Generated starter and status bar on a phone emulator

| Field   | Value                                                                            |
| ------- | -------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                       |
| Targets | `android`                                                                        |
| Device  | emulator: Android phone image (Google APIs, x86_64), Pixel 7 profile with cutout |
| OS      | Android 16 (API 36)                                                              |
| Script  | `packages/platform/tests/native-device/android-starter.mjs` `--form phone`       |
| Result  | Passed every script check                                                        |
| Source  | This record, from the run output for the pull request that added it              |

The unmodified generated starter rendered its themed background, title and button. The status bar was 136 px high in portrait and 74 px in landscape, and the title started below it in both orientations. Three taps changed the button in the screenshot and the instrumented starter logged a count of three. Neither variant logged an error.

On the same build, the previous button detector failed with `no button (72401 pixels in 164052)`. Matching the button's opaque fill exactly kept the anti-aliased title out of its bounds and identified the portrait button from y=412 through y=552.
