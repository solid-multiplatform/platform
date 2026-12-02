# Android services on a phone emulator

| Field   | Value                                                                                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                                                                 |
| Targets | `android`                                                                                                                                                                                                  |
| Device  | emulator: Android phone image, API 36                                                                                                                                                                      |
| OS      | Android API 36                                                                                                                                                                                             |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                                            |
| Result  | 35 rows, 0 failed, in two consecutive runs                                                                                                                                                                 |
| Source  | docs/targets/android.md ("Device procedures": API 36 phone and TV emulators, 2026-11-18); packages/platform/hosts/native-features.md (the per-service table); commit fd4eea3 ("35 rows each, none failed") |

The probe app drives every default service through the SDK and each result is checked from outside the app with `adb`; the run restores what it changed and removes the probe. A service counts as verified on the phone where `native-features.md` says "verified by `verify`".

The raw output of this run is not in the repository. This record was written from the committed sources above.
