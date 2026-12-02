# Generated starter on a phone emulator

| Field   | Value                                                                                                                                                                                                                                                                   |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                                                                                                                              |
| Targets | `android`                                                                                                                                                                                                                                                               |
| Device  | emulator: Android phone image, API 36                                                                                                                                                                                                                                   |
| OS      | Android API 36                                                                                                                                                                                                                                                          |
| Script  | `packages/platform/tests/native-device/android-starter.mjs` `--form phone`                                                                                                                                                                                              |
| Result  | passed: every check of the script; it reports checks, not a count                                                                                                                                                                                                       |
| Source  | docs/targets/android.md ("Device procedures": API 36 phone and TV emulators, 2026-11-18) (screenshots of the starter on both emulators, its button counting three presses); commit bbbbb43 ("Passes on an Android TV and a phone emulator with the unmodified starter") |

The unmodified generated starter (its entry calls `startApp(nativeHost({ form: 'phone' }), ...)`) is built and installed; the script checks the log for errors, the themed screen with a title and a button in a screenshot, three taps counted, Back and the status-bar clearance.

The raw output of this run is not in the repository. This record was written from the committed sources above.
