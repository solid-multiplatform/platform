# Android keyboard dismissal on a TV emulator

| Field   | Value                                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                                   |
| Targets | `android-tv`                                                                                                                 |
| Device  | emulator: Android TV image (`system-images;android-36;android-tv;x86_64`), 1920x1080 at density 320                          |
| OS      | Android API 36                                                                                                               |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form tv`                                                 |
| Result  | 42 rows, 0 failed. `softKeyboard`: pass. `viewport`: pass, safe area 54,96,54,96 (the 5% overscan floor; the image has none) |
| Source  | this record, written from the run's output on the day; the code is that of the pull request that added this record           |

The `softKeyboard` row: the probe's own native field takes focus and asks for the keyboard, the check waits until the input method service reports it shown (`dumpsys input_method`, `mInputShown=true`), then the probe calls `dismissKeyboard()` and the check waits until the service reports it hidden. The TV's keyboard covers the window without an inset (its keyboard inset stays 0), so the window manager's insets are not the signal here.

The raw output of this run is not in the repository.
