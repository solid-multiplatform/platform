# Roku connectivity seed, lifecycle and memory pressure on a TV

| Field   | Value                                                                                                                                                                      |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                                                                                 |
| Targets | `roku`                                                                                                                                                                     |
| Device  | physical: TCL 50S435 Roku TV                                                                                                                                               |
| OS      | Roku OS 16.1.4                                                                                                                                                             |
| Script  | `scripts/lab/lab.mjs` `roku build`, `roku install`, `roku launch`, `roku shot`, on an app made by `solid-platform init --targets roku` whose screen prints each line below |
| Result  | 6 lines, each as expected                                                                                                                                                  |
| Source  | This record (work unit services-u04)                                                                                                                                       |

The app was built from this repository's packages without Instant Resume (no `sdk_instant_resume` in its manifest), and nothing in it subscribes to connectivity. The TV was online. What the screen showed:

| Step                                                                             | Result                                                                                                 |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `peekService('connectivity')`, then `online()` and `connectionQuality()` at once | `online()` true, `connectionQuality()` undefined: the device had not answered yet                      |
| The same, after waiting for the Task thread's answer                             | `online()` true, `connectionQuality()` `{ saveData: false, type: 'wifi' }`, 439 ms after the first use |
| `serviceAvailable('lifecycle')`, then `active()`                                 | available, `active()` true: the lifecycle service is there for a channel without Instant Resume        |
| `deviceMemory()`                                                                 | `{ lowMemory: false }`                                                                                 |
| `onMemoryPressure(listener)`                                                     | returned an unsubscribe function; no pressure came during the run                                      |
| End of the run                                                                   | the last line was printed                                                                              |

What this run does not show: a TV started offline (the lab reaches the TV over the network), the firmware's internet-status and low-memory events, and the link type checked against the TV's own settings.

The raw output of this run (a screenshot) is not in the repository.
