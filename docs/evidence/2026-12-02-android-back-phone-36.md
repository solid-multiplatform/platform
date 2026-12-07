# Android phone Back with predictive back, API 36 emulator

| Field   | Value                                                                                                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-02                                                                                                                                                                              |
| Targets | `android`                                                                                                                                                                               |
| Device  | emulator: `system-images;android-36;google_apis;x86_64`, Pixel 7 profile; set to three-button navigation before the run, switched to gestures by the check and back                     |
| OS      | Android 16 (API 36)                                                                                                                                                                     |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                         |
| Result  | 37 rows, 0 failed; the `back` row passed                                                                                                                                                |
| Source  | The pull request "M1: Android Back through OnBackPressedCallback with predictive back" (this record, `docs/targets/android.md`, `packages/platform/hosts/nativescript/back.android.ts`) |

The `back` row's detail: "held handler: Back key and edge swipe handled in the scene, app kept in front; at the root the swipe (the system's back-to-home) and Back key left the app without reaching it".

What the row checks, all from outside the app with `adb`: with a handler held on the host's dispatcher (`back.wants()` true), `input keyevent KEYCODE_BACK` and a left-edge `input swipe` each reach the scene once and the probe stays the resumed activity; System UI logs the swipe as `BackNavigationInfo{mType=TYPE_CALLBACK`. With the handler released (`back.wants()` false), the root swipe is logged as `TYPE_RETURN_TO_HOME` (the system's own back-to-home, with its preview) and the Back key also leaves the app; neither reaches the scene.

Control, by hand on the same emulator and probe build: with `hosts/nativescript/back.android.ts` and `hosts/android/index.mjs` as they are on `main` (Back through NativeScript's `activityBackPressed`), the root swipe was logged as `TYPE_CALLBACK`: NativeScript's own always-enabled `OnBackPressedCallback` took it and the host finished the activity. The row's root assertion fails there.

An earlier run the same day, on the same emulator already in gesture navigation and with the check before its final form (it switched navigation mode after holding the handler; not needed there), also passed the `back` row; that run failed `geolocation` (the first position was the emulator's previous fix) and `fullscreen` (the activity did not come back out of picture-in-picture within 20 s on a loaded machine), neither of which goes through Back. Both runs hid ANR dialogs on the emulator (`settings put global hide_error_dialogs 1`, removed afterwards): on the loaded machine a System UI ANR dialog once took input focus and swallowed the Back key.

After rebasing onto `main` with the `systemBars` probe changes (2026-12-03), the probe was rebuilt from scratch and run again on a fresh emulator of the same image, from three-button navigation: 37 rows, 1 failed. `back` and `systemBars` passed; `fullscreen` failed as above (picture-in-picture did not end within 20 s).

The raw output of these runs is not in the repository.
