# Background video audio on a phone emulator

| Field   | Value                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                                                                    |
| Targets | `android`                                                                                                                     |
| Device  | emulator: Android phone image (Google APIs, x86_64), 1080 × 2400 at 420 dpi                                                   |
| OS      | Android 16 (API 36)                                                                                                           |
| Script  | `packages/platform/tests/native-device/android-video.mjs` `--serial emulator-<port> --app <directory> --build`                |
| Result  | 17 of 17 Media3 conformance cases passed, including idle timing, followed by scene, picture-in-picture, and background checks |
| Source  | The commit adding this record follows the successful Android background playback emulator run.                                |

The CLI-generated app used `video.backgroundPlayback: true`. The merged APK declared the Media3 foreground service. After pressing Home, the driver verified that the app was behind the launcher and that its service was foreground. The app's own media session was active with the title `Solid Video Probe` and artist `Media3`. Playback advanced from 0.60 to 0.99 seconds while the launcher was in front. Stopping playback removed the service and session. With the background setting off, pressing Home paused playback.
