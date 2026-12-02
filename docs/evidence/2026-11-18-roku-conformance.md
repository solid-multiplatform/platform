# Roku scene conformance on a TV

| Field   | Value                                                                                                                                                                        |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                                   |
| Targets | `roku`                                                                                                                                                                       |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                                                                                        |
| OS      | Roku OS 16.0.4                                                                                                                                                               |
| Script  | `packages/platform/tests/roku-device/run-conformance.mjs`                                                                                                                    |
| Result  | 15 passed, 0 failed                                                                                                                                                          |
| Source  | docs/targets/roku.md ("Device procedures": TCL 50S435, Roku OS 16.0.4, 1080p, recorded 2026-11-18); commit 33da33d ("all 15 cases pass, including the idle scheduling case") |

The shared scene conformance suite (`packages/renderer/conformance`) runs against the SceneGraph backend on the TV; the script reads each case's result from the device console.

The raw output of this run is not in the repository. This record was written from the committed sources above.
