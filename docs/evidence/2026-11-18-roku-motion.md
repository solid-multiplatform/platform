# Roku render-thread motion on a TV

| Field   | Value                                                                                                                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-11-18                                                                                                                                                                                                                 |
| Targets | `roku`                                                                                                                                                                                                                     |
| Device  | physical: TCL 50S435 Roku TV at 1080p                                                                                                                                                                                      |
| OS      | Roku OS 16.0.4                                                                                                                                                                                                             |
| Script  | `packages/platform/tests/roku-device/run-motion.mjs`                                                                                                                                                                       |
| Result  | 9 passed, 0 failed                                                                                                                                                                                                         |
| Source  | docs/targets/roku.md ("Device procedures": TCL 50S435, Roku OS 16.0.4, 1080p, recorded 2026-11-18); docs/performance.md ("the motion harness passed 9/9 with no JavaScript timer armed while animating or after settling") |

`x`, `y` and `alpha` animations run on the SceneGraph render thread: pauses, completion and interrupt positions from screenshots, and the timer counts the app prints.

The raw output of this run is not in the repository. This record was written from the committed sources above.
