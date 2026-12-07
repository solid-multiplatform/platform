# Video and scene layering on an Android TV emulator

| Field   | Value                                                                                                                                     |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-03                                                                                                                                |
| Targets | `android-tv`                                                                                                                              |
| Device  | emulator: Google TV x86_64 image, 1920 × 1080 at 320 dpi                                                                                  |
| OS      | Android 16 (API 36)                                                                                                                       |
| Script  | `packages/platform/tests/native-device/android-video.mjs` `--serial emulator-<port> --form tv --app <directory> --build`                  |
| Result  | 17 of 17 Media3 conformance cases passed. Scene cutout, overlay order, and advancing playback passed. Picture-in-picture was unavailable. |
| Source  | This record describes the API 36 run that added the TV form to the probe.                                                                 |

The generated app uses the Android TV host's default SurfaceView canvas. The
320 × 180 green clip filled the cutout at (40, 120). A red scene child was visible
inside the video rectangle, proving that the scene draws over the video.
Playback advanced from 0.86 to 1.87 seconds.
