# Roku video adapter on a TV

| Field   | Value                                                                                                                            |
| ------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-19                                                                                                                       |
| Targets | `roku`                                                                                                                           |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                                            |
| OS      | Roku OS 16.0.4                                                                                                                   |
| Script  | `packages/platform/tests/roku-device/run-video.mjs`                                                                              |
| Result  | 16 passed, 0 failed                                                                                                              |
| Source  | docs/targets/roku.md ("Device procedures"); commit edfb3a3 ("VIDEO RESULT passed=16 failed=0" on the TCL 50S435, Roku OS 16.0.4) |

Opens paused at 3 s, plays, pauses, resumes, seeks forward with Fwd, reaches the end, maps a 404 to `prepare-failed` with the firmware's code and message, and tears down with no pending timer. The source is a public HTTPS MP4. DRM was not exercised.

The raw output of this run is not in the repository. This record was written from the committed sources above.
