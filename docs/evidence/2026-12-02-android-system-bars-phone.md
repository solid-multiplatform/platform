# Android system bars on a phone emulator

| Field   | Value                                                                                                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-02                                                                                                                                                                             |
| Targets | `android`                                                                                                                                                                              |
| Device  | emulator: Android phone image (Google APIs, x86_64), API 36, Pixel 7 profile, gesture navigation                                                                                       |
| OS      | Android 16 (API 36)                                                                                                                                                                    |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                        |
| Result  | 36 rows, 0 failed. `systemBars`: pass, "status / navigation were dark hidden / dark shown: glyphs and visibility of each set, glyphs kept across a system theme change, then restored" |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record                                                                     |

The probe app calls `applySystemBarStyle` and the check reads the probe window's own state from the system with `adb shell dumpsys window`, never from the app: the light-bar appearances (`apr=`, where a light bar has dark glyphs) and the bars whose requested visibility is not the default. After each step it waits for exactly the expected state:

- `content` dark/dark, light/light, dark/light and light/dark for the status and navigation bar, so each bar is set on its own and `content` is shown to name the glyphs;
- with the status bar dark and the navigation bar light, the system switched to the other of light and dark mode (`cmd uimode night`), and back with the two bars swapped: once the app has seen the change, the bars are still what it asked for. NativeScript restyles both bars on that change; without the handler this pull request adds, the same step reports "after night yes: light hidden / light shown, not dark hidden / light shown";
- the status bar hidden with the navigation bar shown, then the status bar shown with the navigation bar hidden;
- after the restore, the state from before the check (on this probe the status bar starts hidden by the app theme, so the run covers showing a hidden bar and hiding a shown one).

Not covered by this run: `color`, which Android applies below 15 only, and any Android version other than 16. Of four full runs that day the first had 5 failed rows (`clipboard`, `share`, `links`, `contacts`, `fullscreen`; `systemBars` passed) while the emulator was still showing a launcher "isn't responding" dialog after a cold boot on a loaded machine; the next three had none. The result above is the last one, on the committed code.

The raw output of this run is not in the repository.
