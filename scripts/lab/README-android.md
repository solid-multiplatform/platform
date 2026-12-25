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

Every verb has `usage` and `summary` in its module; `lab phone help` lists them
all (the lab's standard verbs, then `phone also:` with the settings verbs below;
on the TV `rotate`, `cutout` and `nav` show as unsupported) and
`lab phone <verb> --help` prints one. `status` and `build` take no lease (they do not
drive the device). Arguments are checked before the device is asked anything,
so a usage error is exit 2 even when the emulator is down. A verb that needs the
device wakes a display that went to sleep and dismisses the keyguard first (a
dark display draws nothing and would pass `idle`).

## Verbs

| Verb                                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `up [--gpu modes] [--wipe]`                          | Creates the AVD in the lab's AVD home when missing, starts `emulator -no-window -no-audio -no-boot-anim -no-snapshot-save -no-metrics -gpu <mode>` detached, waits for `sys.boot_completed`, keeps the screen on and dismisses the keyguard. `--gpu` is a comma list tried in order. A fresh boot restores the settings the verbs below change (they persist in the AVD's data): font scale 1, the image's theme (phone light, TV dark), and on the phone portrait, the Pixel cutout and gesture navigation. An emulator already up is left as it is (`alreadyUp: true`).                                     |
| `down`                                               | `adb -s <emulator> emu kill`, then SIGTERM/SIGKILL to this AVD's own qemu processes only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `status`                                             | Running, booted, Android release, size, density, the GPU mode and renderer it booted with, the app in front, this agent's app and its pid.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `build <appDir>`                                     | An app whose `build.mjs` takes its scratch directory from `GALLERY_SCRATCH` and its output directory from `GALLERY_OUT` (and `--tv` for the TV), as apps/gallery's does, builds through it under the agent's scratch (output in `<scratch>/build/out`, nothing written to the checkout); other apps (archive/mobile-demo's script writes to a fixed shared directory) are scaffolded with `solid-platform init` and built with `solid-platform build` (a debug APK). x86_64 only (`-Pabis`), no Gradle daemon left behind. The log is written as the build runs. The APK is copied to scratch and remembered. |
| `install [apk]`                                      | `adb install -r`; a signature mismatch uninstalls and retries once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `launch`, `stop`                                     | `am start -W` (string extras with `--arg k=v`, a VIEW intent with `--deeplink`); `am force-stop`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `key`, `tap`, `swipe`, `text`                        | `input`. Keys take `KEYCODE_*`, numbers, or Up Down Left Right Select Back Home Menu Play Pause Rewind FastForward Enter Tab Escape Space Backspace Search.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `shot [out.png] [--settle s]`                        | `screencap -p`. `--settle` first waits until two raw captures 500 ms apart are equal and not black.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tree [--overflow] [--all]`                          | `uiautomator dump` of the app in front plus `dumpsys window`: `{ viewport, safeArea, rotation, package, nodes[], overflow? }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `perf --seconds N [--input script]`                  | A Perfetto trace while the input script runs; frame times from the app layer's buffer latches. The script is checked first; `perfetto --background-wait` returns once the data sources run, then the input starts. Falls back to `dumpsys SurfaceFlinger --latency` (`--source sf` forces it). `missedFrames` counts lost display refreshes; `contentFps` and `missedContentFrames` measure against the rate the content runs at (below).                                                                                                                                                                     |
| `idle --seconds N [--settle s]`                      | Frames drawn, Choreographer frame callbacks and thread wakeups with no input. Passes only against `baseline`: 0 frames, 0 callbacks and at most 1 main-thread wakeup a second (an idle Settings app: 0.2; a frame loop: 60). The wakeup limit is what catches a loop with `--source sf`, which cannot see callbacks.                                                                                                                                                                                                                                                                                          |
| `mem`                                                | `dumpsys meminfo <package>` App Summary in bytes; `raw` is the full dump. `textureBytes` is absent (with a note) when meminfo has no GL rows, as with `-gpu host`.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `logs [--since t] [--tags] [--follow [--seconds N]]` | logcat of the app's pid, or of the tags SolidTV, SolidRefresh and SolidMultiplatform. A follow holds the device's lease until Ctrl-C or `--seconds`; agents should bound it.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `record <out.mp4> --seconds N`                       | `screenrecord` on the device, pulled to the path.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `insets`, `ime`, `fontscale`, `dark`                 | Both forms. `ime show <x> <y>` taps a text field and waits for the keyboard; `hide` sends Back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `rotate`, `cutout`, `nav`                            | Phone only; on the TV they exit 3 with `unsupported: true`. Each waits until the window manager's insets have changed and are stable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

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

| Step                                    | Phone                                                 | TV                                    |
| --------------------------------------- | ----------------------------------------------------- | ------------------------------------- |
| `up`, AVD created and first boot        | 28.2 s                                                | AVD 16 s, boot 84.7 s                 |
| `up`, later boots with `-gpu host`      | 30.3 s, 14.1 s, 12.1 s (+3.5 s restoring the display) | 34.6 s, 38.5 s, 32.4 s, 12.1 s        |
| `up` with `swiftshader_indirect`        |                                                       | 14.1 s                                |
| `down`                                  | 1.1 s                                                 | 1 to 3.6 s                            |
| `build apps/gallery`, no Gradle daemon  | 118 s, 35.4 MB APK                                    | 123 s                                 |
| `build` of a `solid-platform init` app  | 80 s, 57 s; 83.4 MB debug APK                         |                                       |
| `install`                               | 1.9 s over the same app                               | 17.7 s new, 1.7 s over the same app   |
| `launch`, cold (`TotalTime`)            | 242 to 588 ms                                         | 273 to 564 ms; 8289 ms on SwiftShader |
| `launch`, hot                           | 116 ms                                                |                                       |
| `ime show` (first keyboard) / `hide`    | 7.7 s on a new AVD, 1.1 s later / 1.4 to 1.8 s        |                                       |
| `rotate`, `cutout`, `nav` (each change) | 1.7 s, 2.5 s (4.2 s back to `device`), 2.1 s          |                                       |

The builds ran while other agents used the machine; the earlier 60 s TV build
reused a warm Gradle daemon, which the lab no longer leaves behind.

The integrated tool from a cold start (`node scripts/lab/lab.mjs`, one lease per
emulator, 2026-12-24): phone `up` 20.3 s (boot 18.2 s), `build apps/gallery`
141 s, `install` 6.0 s (uninstalling an older signature), cold `launch` 1482 ms,
`tree --overflow` 2 to 3 s, `down` 1.2 s; TV `up` 17.4 s, `build` 151 s,
`install` 3.1 s, cold `launch` 268 ms, `down` 2.1 s. Each verb that only talks
to the device (`key`, `tap`, `text`, `insets`, `mem`, `logs`) took 80 to 220 ms.

Frames of the gallery (`perf`, host GPU, 60 Hz):

| Run                                         | Frames | p50 ms | p90 ms | p99 ms | max ms | Missed |
| ------------------------------------------- | -----: | -----: | -----: | -----: | -----: | -----: |
| Phone, 8 s of swipes (Perfetto)             |    305 |  16.72 |  18.22 |  50.02 |  50.07 |     34 |
| Phone, swipes, SurfaceFlinger fallback      |     91 |  17.06 |  33.58 |        |        |        |
| TV, 10 s of D-pad keys (Perfetto)           |     76 |  16.64 |  17.12 |  17.82 |        |      0 |
| TV, 5 s, 4 keys (Perfetto, through lab.mjs) |     19 |  16.59 |  18.20 |  18.32 |  18.32 |      0 |
| TV, keys, SurfaceFlinger fallback           |     38 |  16.61 |        |        |        |        |
| TV, keys, SwiftShader                       |     23 |  77.39 |  92.06 |        |        |     43 |
| Phone, 8 s, 3 swipes, during a TV build     |    129 |  17.57 |  34.35 |  62.81 |  77.61 |     43 |
| TV, 6 s, Down/Up x4 (Perfetto)              |     76 |  16.60 |  18.71 |  19.97 |  19.97 |      0 |
| TV, the same keys, `--source sf`            |     76 |  16.60 |  17.75 |  18.80 |  18.80 |      0 |
| Phone, 4 s on the Performance screen        |    187 |  17.86 |  32.16 |  44.19 |  44.25 |     38 |
| Phone, 4 s, two swipes on the home rail     |    138 |  17.00 |  33.09 |  50.88 |  50.94 |     29 |
| TV, 4 s on the Performance screen           |    219 |  16.67 |  18.72 |  21.03 |  25.20 |      1 |

`missedFrames` counts display refreshes a frame overran. Content that runs
below the display rate on purpose (a 30 fps video) misses every other refresh
without dropping a frame, so `perf` also reports `contentFps`, the rate the
content runs at (60 / the median number of refreshes between frames), and
`missedContentFrames`, the frames lost at that rate. For the gallery both are
60 fps and the two counts are equal; for 7 frames of a 30 fps stream with one
frame late `missedFrames` is 8 and `missedContentFrames` 1.

`idle` after 3 s to settle (`main/s` is main-thread wakeups a second):

| App                                         | Source         | framesDrawn | frameCallbacks | main/s | Pass |
| ------------------------------------------- | -------------- | ----------: | -------------: | -----: | ---- |
| Gallery, phone, 10 s                        | Perfetto       |           0 |            587 |   61.6 | no   |
| Gallery, phone, 5 s                         | `sf`           |           0 |                |   82.5 | no   |
| Gallery, TV, 8 s                            | Perfetto       |           0 |            468 |   73.6 | no   |
| Gallery, TV, 5 s                            | `sf`           |           0 |                |   89.3 | no   |
| `solid-platform init` template, phone       | Perfetto       |           0 |            465 |   83.8 | no   |
| Settings (`--package com.android.settings`) | Perfetto, `sf` |           0 |              0 | 0.2, 0 | yes  |
| Gallery, phone, 5 s, after the host fix     | Perfetto       |           0 |              0 |    0.3 | yes  |
| Gallery, TV, 5 s, after the host fix        | Perfetto       |           0 |              0 |    0.2 | yes  |
| Gallery, TV, 3 s on the Performance screen  | Perfetto       |         165 |            165 |        | no   |

The first rows are from before the Android host stopped its Choreographer
chain: the gallery drew nothing while idle, but its main thread ran a frame
callback on every vsync (`AChoreographer_frameCallback`, 588 in 10 s), which
breaks the repository's "no idle scheduling" rule. `idle` reported it as a
failure on purpose (before the main-thread limit, `idle --source sf` passed it:
SurfaceFlinger sees no callbacks). With the host on `overhaul` that stops the
chain when nothing is scheduled, the settled gallery passes on both forms.

`mem` of the gallery in front: TV total PSS 109.1 MiB, RSS 236.0 MiB, Java heap
2.9 MiB, native heap 32.7 MiB, code 37.8 MiB, graphics 0; a later build 120.6
MiB PSS on the TV and 134.2 MiB PSS (RSS 268.1 MiB, native heap 50.5 MiB) on the
phone.

## What to know

- **The GPU mode is recorded because it decides what frame times mean.**
  `-gpu host` does not fail on a host it cannot use: emulator 37.1.11 accepts
  any `-gpu` value and silently renders with SwiftShader, and a host GL without
  working drivers gives Mesa's llvmpipe. `up` reads SurfaceFlinger's `GLES:`
  line and reports `accelerated: false` for SwiftShader, llvmpipe and softpipe;
  `perf` repeats it and adds a note. On SwiftShader the TV's p50 was 77 ms and a
  cold launch 8.3 s.
- **Scenes are a SurfaceView on both forms** (an app built with
  `surface: 'texture-view'` is not). A SurfaceView scene has its own
  `SurfaceView[...](BLAST)` layer and no frame-timeline rows; a TextureView
  scene is composed by HWUI into the app's window, so the counted layer is
  `<package>/<activity>` and Perfetto's frame timeline has rows for it. `perf`
  counts the rising edges of SurfaceFlinger's `BufferTX - <layer>` counter on
  the app's busiest layer, which works for both.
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
- **The first second after a launch is black.** `shot --settle 3` waits (at
  most 3 s) for a stable non-black frame; use it after `launch`. `--settle`
  takes seconds here; on `desktop` it is a flag.
- **`tree` reads what uiautomator gives.** It lists only nodes visible to the
  user and clips boxes to the display: the gallery's last card in a row is cut
  at x 1080 to 209 px where its siblings are 363, so overflow past the display
  edge cannot be seen. A scene is one GL view; its nodes are the semantic nodes it
  registers (`hosts/nativescript/android-semantics.mjs`), flat children of one
  host view. The host names each one `smp:id/semantics-<id>-in-<parent id>`
  (its view id resource name), so `tree` takes the real semantic parent
  (`parentFrom: "semantics"`, with `semanticsId`). A node whose semantic parent
  is not in the dump (the root, or a group with no role or label: the gallery's
  tab bar) stays a child of the GL view; on the phone gallery 12 of 19 semantic
  nodes had their parent. A build without those names gets inferred parents
  (`parentFrom: "inferred"`): the latest earlier list container whose box
  holds the node's centre. The centre, because the gallery's rows overlap by
  35 px and its tab bar lies over the last row. `--overflow` then reports nodes
  that leave their parent or the display.
- **The TV build exposes no semantic nodes**: the host registers semantics only
  for the `android` (phone) form, so the TV tree is the native view chain and
  one SurfaceView (8 nodes for the gallery).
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
- **Rotate with the app in front.** The Pixel launcher is portrait only: with it
  in front (right after `up`) `rotate landscape` exits 1 with `applied: false`
  and names it. The setting stays, so the next app that allows rotation opens
  rotated.
- **The keyboard opens only on a text field.** `ime show` needs the field's x y
  (the gallery's Create tab: the name field at 540 551); the first show on a new
  AVD took 7.7 s, later 1.1 s, and measured 883 px. `ime` waits up to 15 s.
- **The TV is dark by default** (`dark` reports `true` on a fresh AVD); `up`
  restores that.
- **`mem` of an app in the background is not its working set.** A cached app's
  pages are swapped (`TOTAL SWAP PSS` about 60 MB on the phone), and the phone showed
  a 1 MiB native heap until the app came back to the front. With the host GPU,
  GL memory lives on the host: `graphics` is 0 and `textureBytes` is absent.
- **Builds.** Without a Gradle daemon each build starts a fresh JVM (about two
  minutes for the gallery); a daemon would stay for hours with NativeScript's
  16 GiB heap. apps/gallery's `build.mjs` writes its APK and its signing
  keystore to `GALLERY_OUT`, which the lab sets to `<scratch>/build/out`, so
  agents building at once neither share a keystore nor write into the
  checkout; the lab copies the APK to `<scratch>/` right after. A scaffolded app is installed under its config's `id`
  (init would name it after the scratch directory).
- **`logs --follow` keeps the device.** It holds the lease until Ctrl-C or
  `--seconds`; give agents' follows a bound.

## Tests

```sh
node --test scripts/lab/tests/android.test.mjs
```

They cover what needs no device: the `dumpsys window`, uiautomator, meminfo,
`am start`, `aapt2 badging`, SurfaceFlinger list and latency parsers (fixtures
trimmed from these emulators), parent inference and the overflow check, frame
statistics, the idle verdict, input scripts, key names and shell quoting, which
`build.mjs` the build trusts and the app id of a scaffolded build, the serial
guard, the target modules' shape, and that argument errors exit 2 before any
adb call.
