# Android haptics on a phone emulator

| Field   | Value                                                                                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-02                                                                                                                                                                                                                                                                                  |
| Targets | `android`                                                                                                                                                                                                                                                                                   |
| Device  | emulator: Android phone image (Google APIs, x86_64, Pixel 7 profile), API 36                                                                                                                                                                                                                |
| OS      | Android API 36                                                                                                                                                                                                                                                                              |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                                                                                                                             |
| Result  | haptics passed in two consecutive runs. Whole run: 36 rows, 1 failed (contacts, a frame-gap budget, on a heavily loaded host); the run before it had 36 rows, 5 failed (clipboard, share, geolocation, contacts, fullscreen), with a system "not responding" dialog left over from the boot |
| Source  | The pull request that added `selectionFeedback` and `notificationFeedback` (the haptics check in `packages/platform/tests/native-device/android-verify.mjs`)                                                                                                                                |

The haptics check plays a 120 ms vibration, then a selection and a success, warning and error notification through the SDK. For each one, it waits for a new `dumpsys vibrator_manager` entry under the probe's package with the `HapticFeedbackConstants` value the provider used. In this run every effect finished, with the touch feedback setting on:

| Call                              | Recorded reason                      | Played                  |
| --------------------------------- | ------------------------------------ | ----------------------- |
| `vibrate(120)`                    | none                                 | `Step=120ms`            |
| `selectionFeedback()`             | `performHapticFeedback(constant=4)`  | `Prebaked=TEXTURE_TICK` |
| `notificationFeedback('success')` | `performHapticFeedback(constant=16)` | `Prebaked=CLICK`        |
| `notificationFeedback('warning')` | `performHapticFeedback(constant=0)`  | `Prebaked=HEAVY_CLICK`  |
| `notificationFeedback('error')`   | `performHapticFeedback(constant=17)` | `Prebaked=DOUBLE_CLICK` |

An emulator has no motor, so this shows what the system was asked to play, not what a person would feel. API levels below 30 (where outcomes fall back to impacts) were not run.

The raw output of this run is not in the repository.
