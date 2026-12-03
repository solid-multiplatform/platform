# Android system bars across a theme change, on a phone emulator

| Field   | Value                                                                                                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                                                                                                                             |
| Targets | `android`                                                                                                                                                                              |
| Device  | emulator: Android phone image (Google APIs, x86_64), API 36, Pixel 7 profile, gesture navigation                                                                                       |
| OS      | Android 16 (API 36)                                                                                                                                                                    |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                        |
| Result  | 36 rows, 0 failed. `systemBars`: pass, "status / navigation were dark hidden / dark shown: glyphs and visibility of each set, glyphs kept across a system theme change, then restored" |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record                                                                     |

The same check as [the run of the day before](2026-12-02-android-system-bars-phone.md), read from the system with `adb shell dumpsys window`, with two steps more:

- with the status bar's glyphs dark and the navigation bar's light, the system is switched to the other of light and dark mode (`cmd uimode night`), and back with the two bars swapped. Once the app has seen the change, the bars are still what it asked for. NativeScript restyles both bars on that change; with the handler of this pull request not registered, the step reports "after night yes: light hidden / light shown, not dark hidden / light shown".
- both bars hidden, straight after a style that hid one of them, then the restore: the bars are as they were before the check. With the provider reading the previous visibility from the window's insets, as it did, the step reports "bars dark hidden / dark shown (waited 15000 ms; last: dark shown / dark hidden)".

Both failing reports are from `verify --only systemBars` runs on the same emulator, the same day, with the fix taken out.

Not covered by this run: `color`, which Android applies below 15 only, and any Android version other than 16.

The raw output of this run is not in the repository.
