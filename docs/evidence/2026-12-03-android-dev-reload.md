# Live reload of a generated Android phone app

| Field   | Value                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Date    | 2026-12-03                                                                                                                           |
| Targets | `android`                                                                                                                            |
| Device  | emulator: Pixel 4, Google APIs x86_64                                                                                                |
| OS      | Android 15 (API 35)                                                                                                                  |
| Script  | `packages/platform/cli/main.mjs` dev android --device <serial>                                                                       |
| Result  | Adding an Android-specific entry changed the visible button label; deleting it restored the shared entry without restarting the CLI. |
| Source  | NativeScript sync logs and the app's accessibility tree on the emulator.                                                             |

The starter showed “Pressed 0 times”. Adding `src/app.android.tsx` with the same button labelled “Live Android 0 times” rebuilt the bundle, restarted the app, and exposed the new label. On deleting the file the shared label returned. The device was selected from multiple attached emulators. Terminating the CLI session released the target build lock.
