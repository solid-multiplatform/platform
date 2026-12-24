# Device lab: Android phone and Android TV emulators

The `phone` and `tv` targets of the device lab (`README.md`). Both are local
emulators run headless; the code is `lib/android.mjs`, and `targets/phone.mjs`
and `targets/tv.mjs` only pick the profile and the verbs a form has. `lab` means
`node scripts/lab/lab.mjs`.

| Target  | AVD            | Device (lease key) | Profile                                                     | System image                         |
| ------- | -------------- | ------------------ | ----------------------------------------------------------- | ------------------------------------ |
| `phone` | `smp-phone-36` | `emulator-5600`    | Pixel 7: 1080x2400, 420 dpi, punch-hole cutout, gesture nav | `android-36;google_apis;x86_64` (16) |
| `tv`    | `smp-tv-36`    | `emulator-5602`    | `tv_1080p`: 1920x1080, 320 dpi, D-pad, fixed landscape      | `android-36;android-tv;x86_64` (16)  |

```sh
lab phone up                                  # creates the AVD on first use, boots headless
lab phone build apps/gallery                  # the app's build.mjs, or solid-platform build
lab phone install                             # the last build
lab phone launch --arg page=watch             # string extras; --deeplink uri for a VIEW intent
lab phone swipe 540 1800 540 600 300
lab phone shot --settle 5                     # waits for a stable, non-black frame
lab phone tree --overflow                     # exit 1 when a node leaves its parent or the display
lab phone perf --seconds 8 --input "swipe 540 1800 540 600 300; sleep 400; swipe 540 600 540 1800 300"
lab phone idle --seconds 10                   # exit 1 unless the scene draws and schedules nothing
lab tv key Down Down Right Select --gap 300
lab tv perf --seconds 10 --input "key Right; sleep 400; key Right; sleep 400; key Left"
lab phone rotate landscape                    # phone only: rotate, cutout, nav
lab phone down
```

Every verb has `usage` and `summary` in its module; `lab phone <verb> --help`
prints them. `status` and `build` take no lease (they do not drive the device).

## Verbs

| Verb                                   | What it does                                                                                                                                                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `up [--gpu modes] [--wipe]`            | Creates the AVD in the lab's AVD home when missing, starts `emulator -no-window -no-audio -no-boot-anim -no-snapshot-save -no-metrics -gpu <mode>` detached, waits for `sys.boot_completed`, keeps the screen on and dismisses the keyguard. `--gpu` is a comma list tried in order.       |
| `down`                                 | `adb -s <emulator> emu kill`, then SIGTERM/SIGKILL to this AVD's own qemu processes only.                                                                                                                                                                                                  |
| `status`                               | Running, booted, Android release, size, density, the GPU mode and renderer it booted with, the app in front, this agent's app and its pid.                                                                                                                                                 |
| `build <appDir>`                       | An app with a `build.mjs` (apps/gallery) builds through it with `GALLERY_SCRATCH` under the agent's scratch (and `--tv` for the TV); other apps are scaffolded with `solid-platform init` and built with `solid-platform build`. x86_64 only. The APK is copied to scratch and remembered. |
| `install [apk]`                        | `adb install -r`; a signature mismatch uninstalls and retries once.                                                                                                                                                                                                                        |
| `launch`, `stop`                       | `am start -W` (string extras with `--arg k=v`, a VIEW intent with `--deeplink`); `am force-stop`.                                                                                                                                                                                          |
| `key`, `tap`, `swipe`, `text`          | `input`. Keys take `KEYCODE_*`, numbers, or Up Down Left Right Select Back Home Menu Play Pause Rewind FastForward Enter Tab Escape Space Backspace Search.                                                                                                                                |
| `shot [out.png] [--settle s]`          | `screencap -p`. `--settle` first waits until two raw captures 500 ms apart are equal and not black.                                                                                                                                                                                        |
| `tree [--overflow] [--all]`            | `uiautomator dump` of the app in front plus `dumpsys window`: `{ viewport, safeArea, rotation, package, nodes[], overflow? }`.                                                                                                                                                             |
| `perf --seconds N [--input script]`    | A Perfetto trace while the input script runs; frame times from the app layer's buffer latches. Falls back to `dumpsys SurfaceFlinger --latency` (`--source sf` forces it).                                                                                                                 |
| `idle --seconds N [--settle s]`        | Frames drawn, Choreographer frame callbacks and thread wakeups with no input. Passes only when both counts are 0.                                                                                                                                                                          |
| `mem`                                  | `dumpsys meminfo <package>` App Summary in bytes; `raw` is the full dump.                                                                                                                                                                                                                  |
| `logs [--since t] [--tags] [--follow]` | logcat of the app's pid, or of the tags SolidTV, SolidRefresh and SolidMultiplatform.                                                                                                                                                                                                      |
| `record <out.mp4> --seconds N`         | `screenrecord` on the device, pulled to the path.                                                                                                                                                                                                                                          |
| `insets`, `ime`, `fontscale`, `dark`   | Both forms. `ime show <x> <y>` taps a text field and waits for the keyboard; `hide` sends Back.                                                                                                                                                                                            |
| `rotate`, `cutout`, `nav`              | Phone only; on the TV they exit 3 with `unsupported: true`. Each waits until the window manager's insets have changed and are stable.                                                                                                                                                      |

An input script (`--input` of `perf`) is `key`, `tap`, `swipe`, `text` and
`sleep <ms>` commands separated by `;` or new lines; `@file` reads one from a
file.

## Where things live

- AVDs: `~/.local/share/smp-lab/avd` (`LAB_AVD_HOME`). The AVDs in the login
  environment's `ANDROID_AVD_HOME` belong to another project; the lab neither
  uses nor changes them. `smp-phone-36` is 1.8 GB on disk, `smp-tv-36` 1.2 GB.
- `ANDROID_TMP` is `/var/tmp/smp-lab/android-tmp`. The emulator log and the boot
  record (GPU mode, renderer, boot time) are in `/var/tmp/smp-lab/android/`.
- Screenshots, traces, recordings, APKs and build trees are in the agent's
  scratch directory, `/var/tmp/smp-lab/<agent>/<target>/`.
- The adb server (port 5037) is shared with other devices on this machine. The
  lab never kills or restarts it, always passes `-s`, and `adbDevice()` refuses
  any serial but `emulator-5600` and `emulator-5602` (exit 2).

## Measured here

On this workstation (Radeon RX 7900 XT, Mesa 26.3, emulator 37.1.11), 2026-12-24.

| Step                                 | Phone                                | TV                                     |
| ------------------------------------ | ------------------------------------ | -------------------------------------- |
| `up`, AVD created and first boot     | 28.2 s                               | AVD 16 s, boot 84.7 s                  |
| `up`, later boots with `-gpu host`   |                                      | 34.6 s, 38.5 s                         |
| `up` with `swiftshader_indirect`     |                                      | 14.1 s                                 |
| `down`                               | 1.1 s                                | 1 to 3.6 s                             |
| `build apps/gallery`                 | 202 s (the first build), 35.4 MB APK | 60 s                                   |
| `install`                            |                                      | 17.7 s                                 |
| `launch`, cold (`TotalTime`)         | 242 to 588 ms                        | 273 and 564 ms; 8289 ms on SwiftShader |
| `launch`, hot                        | 116 ms                               |                                        |
| `ime show` (first keyboard) / `hide` | 7.7 s / 1.8 s                        |                                        |

Frames of the gallery (`perf`, host GPU, 60 Hz):

| Run                                         | Frames | p50 ms | p90 ms | p99 ms | max ms | Missed |
| ------------------------------------------- | -----: | -----: | -----: | -----: | -----: | -----: |
| Phone, 8 s of swipes (Perfetto)             |    305 |  16.72 |  18.22 |  50.02 |  50.07 |     34 |
| Phone, swipes, SurfaceFlinger fallback      |     91 |  17.06 |  33.58 |        |        |        |
| TV, 10 s of D-pad keys (Perfetto)           |     76 |  16.64 |  17.12 |  17.82 |        |      0 |
| TV, 5 s, 4 keys (Perfetto, through lab.mjs) |     19 |  16.59 |  18.20 |  18.32 |  18.32 |      0 |
| TV, keys, SurfaceFlinger fallback           |     38 |  16.61 |        |        |        |        |
| TV, keys, SwiftShader                       |     23 |  77.39 |  92.06 |        |        |     43 |

`idle --seconds 10` on the gallery's first page, after 3 s to settle:

| Target | framesDrawn | frameCallbacks | Wakeups (per s)  | Pass |
| ------ | ----------: | -------------: | ---------------- | ---- |
| Phone  |           0 |            587 | 876 (82.1), main | no   |
| TV     |           0 |            585 | 659 (60.1), main | no   |

The gallery draws nothing while idle, but its main thread runs a Choreographer
frame callback on every vsync (`AChoreographer_frameCallback`,
`CALLBACK_ANIMATION` and `CALLBACK_INPUT`, 588 each in 10 s in the trace).
Without tracing its main thread switched 603 times in 10 s on the TV and 1203 on
the phone; the Settings app, idle, switched 0 times on its main thread (23 in
all threads). That breaks the repository's "no idle scheduling" rule; finding
the loop is follow-up work. `idle` reports it as a failure on purpose.

`mem` of the gallery in front on the TV: total PSS 109.1 MiB, RSS 236.0 MiB,
Java heap 2.9 MiB, native heap 32.7 MiB, code 37.8 MiB, graphics 0.

## What to know

- **The GPU mode is recorded because it decides what frame times mean.**
  `-gpu host` does not fail on a host it cannot use: emulator 37.1.11 accepts
  any `-gpu` value and silently renders with SwiftShader, and a host GL without
  working drivers gives Mesa's llvmpipe. `up` reads SurfaceFlinger's `GLES:`
  line and reports `accelerated: false` for SwiftShader, llvmpipe and softpipe;
  `perf` repeats it and adds a note. On SwiftShader the TV's p50 was 77 ms and a
  cold launch 8.3 s.
- **Phone scenes are a TextureView, TV scenes a SurfaceView.** On the phone
  HWUI composes the scene into the app's window, so the counted layer is
  `<package>/<activity>` and Perfetto's frame timeline has rows for it. On the
  TV the scene has its own `SurfaceView[...](BLAST)` layer and no frame-timeline
  rows. `perf` counts the rising edges of SurfaceFlinger's `BufferTX - <layer>`
  counter on the app's busiest layer, which works for both.
- **Frame statistics.** Intervals under 100 ms are inside a motion; longer ones
  are rests between inputs and are not frame times. A motion interval that
  spans n refreshes lost n - 1 frames (`missedFrames`). `fps` is frames over the
  whole capture, so it is low when the scene rests between inputs.
- **The SurfaceFlinger fallback is coarser.** `--latency` keeps a layer's last
  127 frames; the lab samples it every second, which covers apps drawing under
  127 fps, but present times are less exact than Perfetto's latches (p90 33.58
  against 18.22 ms on the same kind of run). Layer names on API 36 come from
  `RequestedLayerState{...}` lines with a hex handle prefix and a `#id` suffix.
- **The trace is kept.** `perf` and `idle` save the Perfetto trace under
  `<scratch>/perf/` (`raw`); `trace_processor_shell` is found as in
  `tests/performance/analyze-roku-perfetto.mjs`.
- **The first second after a launch is black.** `shot --settle` waits for a
  stable non-black frame; use it after `launch`.
- **`tree` reads what uiautomator gives.** It lists only nodes visible to the
  user and clips boxes to the display: the gallery's last card in a row is cut
  at x 1080 to 209 px where its siblings are 363, so overflow past the display
  edge cannot be seen. A scene is one GL view; its nodes are the semantic nodes it
  registers (`hosts/nativescript/android-semantics.mjs`), flat children of one
  host view. Their parents are inferred (`inferredParent: true`): the latest
  earlier list container whose box holds the node's centre. The centre, because
  the gallery's rows overlap by 35 px and its tab bar lies over the last row.
  `--overflow` then reports nodes that leave their parent or the display.
- **The TV build exposes no semantic nodes**: its tree is the native view chain
  and one SurfaceView.
- **The Pixel 7 profile has its own punch-hole cutout** (the
  `com.android.internal.emulation.pixel_7` overlay). While it is on, the
  emulated cutout overlays other than waterfall change nothing, so choosing a
  shape turns it off and `cutout device` turns it back on. Measured top
  insets: device and hole 136, tall and corner 126, double 84 top and bottom,
  waterfall 53 left and right, none 0. Overlays land in about a second; System
  UI resizes its bars a moment later, and once lagged until the next change.
- **Rotation and navigation.** Landscape gave a safe area of 74 top, 136 left
  (the cutout), 63 bottom; reverse-landscape put the 136 on the right.
  Three-button navigation is 126 px tall, the gesture bar 63. Changing an
  overlay recreated the gallery's activity in the same process (its scroll
  position reset).
- **The keyboard opens only on a text field.** `ime show` needs the field's x y;
  the first show took 7.7 s and measured 883 px.
- **The TV is dark by default** (`dark` reports `true` on a fresh AVD).
- **`mem` of an app in the background is not its working set.** A cached app's
  pages are swapped (`TOTAL SWAP PSS` about 60 MB on the phone), and the phone showed
  a 1 MiB native heap until the app came back to the front. With the host GPU,
  GL memory lives on the host and `graphics` is 0.

## Tests

```sh
node --test scripts/lab/tests/android.test.mjs
```

They cover what needs no device: the `dumpsys window`, uiautomator, meminfo,
`am start`, `aapt2 badging`, SurfaceFlinger list and latency parsers (fixtures
trimmed from these emulators), parent inference and the overflow check, frame
statistics, key names and shell quoting, the serial guard, and the target
modules' shape.
