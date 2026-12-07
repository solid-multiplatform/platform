# Android phone Back below API 33, API 30 emulator

| Field   | Value                                                                                                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-02                                                                                                                                                                                                                                                                |
| Targets | `android`                                                                                                                                                                                                                                                                 |
| Device  | emulator: `system-images;android-30;default;x86_64`, Pixel 7 profile; three-button navigation, switched to gestures by the check and back                                                                                                                                 |
| OS      | Android 11 (API 30)                                                                                                                                                                                                                                                       |
| Script  | `packages/platform/tests/native-device/android-probe.mjs` `verify --form phone`                                                                                                                                                                                           |
| Result  | `back` row: pass. Whole run: 37 rows, 5 failed (`haptics`, `connectivity`, `notifications`, `geolocation`, `fullscreen`: checks that read what newer Android versions report, such as `dumpsys vibrator_manager` and the notification permission; none goes through Back) |
| Source  | The pull request "M1: Android Back through OnBackPressedCallback with predictive back" (this record, `docs/targets/android.md`, `packages/platform/hosts/nativescript/back.android.ts`)                                                                                   |

The `back` row's detail: "held handler: Back key and edge swipe handled in the scene, app kept in front; at the root the swipe and Back key left the app without reaching it".

Below API 33 there is no predictive back: the Back key and the gesture arrive as `onBackPressed()`, which NativeScript's activity hands to `super` and so to the androidx `OnBackPressedDispatcher`, where the host's callback is enabled only while the scene wants Back. With a handler held, the key and a left-edge `input swipe` each reach the scene once and the probe stays the resumed activity; released, both leave the app without reaching the scene.

An earlier run of the same day failed the swipe: the check switched to gesture navigation after holding the handler, and the overlay switch recreates the activity, so the held handler was gone and the swipe was, correctly, a root Back. The check now switches first and restarts the probe.

The raw output of this run is not in the repository.
