# Android services on a TV emulator

| Field   | Value                                                                                                                                                                                                      |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                                                                 |
| Targets | `android-tv`                                                                                                                                                                                               |
| Device  | emulator: Android TV image, API 36                                                                                                                                                                         |
| OS      | Android API 36                                                                                                                                                                                             |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form tv --shared`                                                                                                                      |
| Result  | 35 rows, 0 failed, in two consecutive runs                                                                                                                                                                 |
| Source  | docs/targets/android.md ("Device procedures": API 36 phone and TV emulators, 2026-11-18); packages/platform/hosts/native-features.md (the per-service table); commit fd4eea3 ("35 rows each, none failed") |

As on the phone. With `--shared` no device-wide setting is changed, so connectivity and colorScheme were checked as state only. A service counts as verified on the TV where `native-features.md` says "verified by `verify`".

The raw output of this run is not in the repository. This record was written from the committed sources above.
