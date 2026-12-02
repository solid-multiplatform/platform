# Roku shapes and effects on a TV

| Field   | Value                                                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                       |
| Targets | `roku`                                                                                                                                                           |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                                                                            |
| OS      | Roku OS 16.0.4                                                                                                                                                   |
| Script  | `packages/platform/tests/roku-device/run-visual.mjs`                                                                                                             |
| Result  | 26 passed, 0 failed; 26 passed, 0 failed with `--tier assets`                                                                                                    |
| Source  | docs/targets/roku.md ("Device procedures": TCL 50S435, Roku OS 16.0.4, 1080p, recorded 2026-11-18); commit 1c52f70 ("26 of 26 on a TCL 50S435 (Roku OS 16.0.4)") |

A screenshot of the visual test app is probed for rounded corners, border thickness, gradient direction and interpolation, four-corner colours and shadow falloff. `--tier assets` forces the image tier on the same TV; that tier has not run on a device that needs it.

The raw output of this run is not in the repository. This record was written from the committed sources above.
