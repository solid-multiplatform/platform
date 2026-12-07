# Gallery Watch on a phone emulator

| Field   | Value                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Date    | 2026-12-03                                                                                                                                 |
| Targets | `android`                                                                                                                                  |
| Device  | emulator: Android phone image (Google APIs, x86_64), 1080 × 2400 at 420 dpi                                                                |
| OS      | Android 16 (API 36)                                                                                                                        |
| Script  | `apps/gallery/tests/video-android.e2e.mjs` `emulator-<port> [apk]`                                                                         |
| Result  | passed Watch playback and scene pixels, entered and exited picture-in-picture, and kept playing in the foreground media service after Home |
| Source  | This record covers the signed APK built from commit `e0acf90`.                                                                             |

The driver started the built APK and tapped the Watch tab and Play button. It checked the bundled clip in the scene and verified the app's own Media3 session. The Watch picture-in-picture button pinned the task. After the app returned to the foreground, the driver pressed Home and checked that playback continued in the app's foreground service.
