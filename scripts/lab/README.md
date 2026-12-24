# Device lab

One command to put an app on a device, drive it and measure it, shared safely
between agents. In this file `lab` means `node scripts/lab/lab.mjs`, run from the
repository root with Node 24 (`export PATH="$HOME/.local/opt/node24/bin:$PATH"`).

| Target    | Device (lease)    | What it is                                                   | Detail                                 |
| --------- | ----------------- | ------------------------------------------------------------ | -------------------------------------- |
| `roku`    | `roku`            | The owner's Roku TV, developer slot                          | this file                              |
| `phone`   | `emulator-5600`   | Android 16 phone emulator `smp-phone-36`, headless           | [README-android.md](README-android.md) |
| `tv`      | `emulator-5602`   | Android 16 TV emulator `smp-tv-36`, headless                 | [README-android.md](README-android.md) |
| `desktop` | `desktop-<agent>` | `solid-desktop` on a private Xvfb per agent, software GL     | [README-desktop.md](README-desktop.md) |
| `windows` | `windows-vm`      | The CI Windows runtime in the `tauri-video-win11` libvirt VM | [README-desktop.md](README-desktop.md) |

```sh
lab doctor                      # every toolchain the targets need, then each device
lab devices                     # who holds which device
lab <target> help               # that target's verbs, its own extras included
```

## From nothing, per target

Set your agent name once; leases, scratch directories
(`/var/tmp/smp-lab/<agent>/<target>/`) and the desktop display are keyed by it.
Take a lease for a session and release it as soon as you are done. Times are
from the runs on 2026-12-24.

```sh
export LAB_AGENT=<your-name>
```

**Roku** (about a minute; the build installs the app's dependencies the first
time; `roku build` takes an app `solid-platform init` made):

```sh
node packages/platform/cli/main.mjs init /var/tmp/smp-lab/$LAB_AGENT/starter --targets roku   # 1.7 s
lab lease acquire roku --ttl 30m
lab roku up                                  # wakes the TV from standby and remembers it
lab roku build /var/tmp/smp-lab/$LAB_AGENT/starter    # 16.5 s; prints artifact: <zip>
lab roku install /var/tmp/smp-lab/$LAB_AGENT/roku/starter-lab.zip   # 1.5 s
lab roku launch                              # 8.4 s until app-ui answers
lab roku key Up Select && lab roku shot      # 0.6 s, 1.6 s
lab roku tree --overflow                     # exit 1 lists cut nodes
lab roku perf --seconds 6 --keys "Up Select wait:500 Select"   # Perfetto, relaunches the app; 20 s
lab roku idle --seconds 8 && lab roku mem && lab roku logs --seconds 4
lab roku down                                # Home, and standby again if the lab woke it
lab lease release roku
```

**Android phone** (`up` 20 s, `build` 2.5 min without a Gradle daemon):

```sh
lab lease acquire phone --ttl 45m
lab phone up && lab phone build apps/gallery && lab phone install && lab phone launch
lab phone shot --settle 3                    # seconds to wait for a stable, non-black frame
lab phone tap 756 2227                       # device pixels; also key, swipe, text
lab phone tree --overflow
lab phone perf --seconds 4 --input "swipe 900 1550 200 1550 300; sleep 800; swipe 200 1550 900 1550 300"
lab phone idle --seconds 5 && lab phone mem
lab phone insets && lab phone ime show 540 551 && lab phone rotate landscape && lab phone cutout none
lab phone down && lab lease release phone
```

**Android TV**: the same with `tv` (`lab tv key Right Right Select` to move;
no `rotate`, `cutout`, `nav`).

**Desktop** (Linux; `up` 0.4 s, `build` 54 s with a cold cargo build):

```sh
lab desktop up && lab desktop build apps/gallery && lab desktop launch
lab desktop key down down select && lab desktop shot --settle
lab desktop resize 800 600 && lab desktop tree --overflow
lab desktop tap 16 254 && lab desktop perf --seconds 4      # the gallery's Performance screen
lab desktop idle --seconds 5 && lab desktop mem
lab desktop down
```

**Windows VM** (`up` 35 s from shut off; `down` is an ACPI shutdown):

```sh
lab lease acquire windows --ttl 45m
lab windows up && lab windows build apps/gallery && lab windows install && lab windows launch
lab windows shot && lab windows key down down
lab windows idle --seconds 4 --settle 10 && lab windows mem
lab windows stop && lab windows down && lab lease release windows
```

Every result is printed as `key: value` lines, or as one JSON object with
`--json`. Files a verb writes (screenshots, traces, raw dumps, logs) go to the
agent's scratch directory, `/var/tmp/smp-lab/<agent>/<target>/`, and their paths
are in the result. Progress goes to stderr.

Exit codes: `0` ok, `1` failed (a check failed, the device refused, `tree --overflow`
found cut nodes, `idle` did not pass), `2` usage, `3` verb unsupported by the
target, `4` device busy (`--wait` ran out).

## Leases

A device serves one agent at a time. Every verb takes a lease on its device for
its own duration and waits in line when another agent holds it:

```text
$ LAB_AGENT=agent-y lab roku status        # while agent-x runs `roku logs --seconds 4`
[lab roku] waiting for roku: held by agent-x (roku logs --seconds 4), position 1 in line
model: TCL 50S435
```

To keep a device across several verbs, take an explicit lease. Verbs run by the
same agent then run inside it, and each one extends it to at least ten minutes:

```text
$ lab lease acquire roku --ttl 45m
device: roku
agent: lab-core
since: 1798144215224
expires: 1798146915224
renewed: false
(exit 0)

$ lab lease status
roku            held by lab-core (lease) until 2026-12-24T21:35:58.557Z

$ LAB_AGENT=other lab roku status --wait 0
lab: roku is busy: held by lab-core (lease: lease, since 2026-12-24T20:05:58.557Z, expires 2026-12-24T21:35:58.557Z)
(exit 4)

$ lab lease release roku
device: roku
released: true
```

- The agent is `--agent`, else `$LAB_AGENT`, else the parent process id. Set
  `LAB_AGENT` once per agent; without it an explicit lease belongs to the shell
  that ran `lab` and ends with it.
- `--wait <time>` bounds the wait (default 30m; `--wait 0` fails at once with
  exit 4 and names the holder). Because `--wait` belongs to the lab, verbs use
  `--timeout` for their own waits.
- Order is first come, first served. The queue and holder live in
  `/var/tmp/smp-lab/locks/<device>.json`, changed only under `flock` on
  `<device>.flock`, so it is safe across processes.
- A lease ends when it is released, when its TTL runs out (`lease renew` extends
  it; default 20m), or when its process dies: a one-shot lease belongs to the
  `lab` process, so a killed verb frees the device at once. Dead holders are
  noticed by pid plus process start time, so a reused pid does not keep a lease.
- `lab devices` and `lab lease status` show holders and how many wait.

## Environment

`ctx.env` is the caller's environment over the device file
`$SMP_DEVICE_ENV` (default `/mnt/ALPH/code/solid-multiplatform/.env`), with fixed
tools on top: Node 24 from `~/.local/opt/node24/bin`,
`JAVA_HOME=/usr/lib/jvm/java-21-openjdk`, `ANDROID_HOME=~/Android/Sdk`. Device
file values are secrets: everything the lab prints or writes is passed through
`redact`, which also masks IPv4 (but loopback), IPv6 and MAC addresses. The
Roku target adds the identifying `device-info` fields (serial, device id, MACs,
network and device names) to the secrets when it connects.

`ctx.toolEnv` is the caller's environment with the same tools and without the
device file (and without `ANDROID_SERIAL`): targets give it to builds,
emulators, X programs, ssh and virsh, none of which needs a device secret.

`ANDROID_SERIAL` from the device file names the owner's physical TV, so the lab
renames it to `SMP_PHYSICAL_ANDROID_SERIAL`; nothing picks it up by default.

`LAB_HOME` moves `/var/tmp/smp-lab` (tests use it). `LAB_DEBUG=1` prints stacks.

## doctor and devices

```text
$ lab doctor
ok      node              Node 24.24.0
ok      pnpm              pnpm 10.33.4 through Corepack
ok      flock             /usr/bin/flock
ok      lab home          /var/tmp/smp-lab
ok      device env        loaded

roku (roku): tools ready; model TCL 50S435, os 16.1.4 build 1213, uiResolution 1080p, powerMode Ready, developerMode true
  ok      device file       ROKU_DEV_IP and ROKU_DEV_PASSWORD set
  ok      trace_processor   Perfetto v59.1-1e9c61e98 (...)

phone (emulator-5600): tools ready; target phone, avd smp-phone-36, serial emulator-5600, running false, booted false
  ok      jdk 21            /usr/lib/jvm/java-21-openjdk/bin/java
  ok      adb               ~/Android/Sdk/platform-tools/adb
  ok      emulator          ~/Android/Sdk/emulator/emulator
  ok      avdmanager        ~/Android/Sdk/cmdline-tools/latest/bin/avdmanager
  ok      aapt2             ~/Android/Sdk/build-tools/36.0.0/aapt2
  ok      system image      ~/Android/Sdk/system-images/android-36/google_apis/x86_64
  ok      kvm               /dev/kvm
  ok      avd               smp-phone-36 in ~/.local/share/smp-lab/avd
  ok      trace_processor   Perfetto v59.1-1e9c61e98 (...)

tv (emulator-5602): ... (the same, with the android-tv image)

desktop (desktop-lab): tools ready; up false, agent lab
  ok      Xvfb, openbox, xdotool, xprop, import, cargo, hermes source, hermes build
  ok      ffmpeg, dbus-daemon, busctl, at-spi          (warn when missing: record, tree)

windows (windows-vm): tools ready; domain tauri-video-win11, state shut off
  ok      virsh, domain, ssh, scp, gh, curl, unzip, tar, magick
(exit 0, 1.5 s)
```

(The desktop and windows lines are folded here; doctor prints one check per
line.) Each target's `doctor(probe)` lists what it needs: `missing` makes the
target `not ready` (its verbs would fail), `warn` marks what only some verbs
use. `doctor` then runs each target's `status` without waiting (a held device
shows `roku is busy: held by ...`); `--no-devices` skips that. It exits 1 only
when something every target needs (pnpm, flock, the lab home) is missing.

```text
$ lab devices
roku     roku            free
phone    emulator-5600   free
tv       emulator-5602   free
desktop  desktop-lab     free
windows  windows-vm      free
```

## Writing a target

`targets/<name>.mjs` exports:

```js
export default {
  name: 'roku',
  device: 'roku', // or (env, agent) => `desktop-${agent}`; the lease is per device
  summary: '...',
  doctor: (probe) => [probe.tool('ffmpeg', 'record', 'warn')], // [{status, name, detail}]
  verbs: {
    shot: {
      summary: '...',
      usage: 'shot [out.png]',
      run: async (ctx, argv) => result,
    },
  },
};
```

`ctx` is `{ target, device, agent, scratch, env, toolEnv, repoRoot, json, home,
log(msg), redact(str), secret(value), sh(cmd, args, opts) -> {code, stdout,
stderr}, state, lease }`:

- `log` writes to stderr, redacted. stdout is the result only.
- `secret(value)` adds a value to the redaction set for this run.
- `sh` is `spawnSync` with `ctx.env`; `opts.stream` passes the child's output
  through to stderr, `opts.encoding: 'buffer'` returns buffers.
- `state` reads and writes `/var/tmp/smp-lab/state/<device>.json`, the device's
  memory across runs (what `up` changed, what `install` replaced, baselines).
- `lease` is the lease the verb runs under (`token`, `since`, `reentrant`).

`lib/cli.mjs` has what every target shares: `options(argv, spec)` (types
`string`, `boolean`, `number`, `duration`, `list`; unknown options are usage
errors), `integer`, `integers`, `number(value, name, min, max)`, `fail`, `EXIT`,
`sleep`, `tail`, and `exec(command, args, {env, timeout, input, binary,
logFile})`, an async spawn that never rejects (`code` 127 when the command is
missing, 124 on its timeout) with `must` as the throwing form. `lib/png.mjs`
reads PNG sizes. Check every argument before touching the device, so a usage
error is exit 2 even when the device is off. `doctor`'s `probe` is `{env,
toolEnv, repoRoot, which(cmd), exists(path), tool(cmd, purpose, missing),
file(name, path, purpose, missing)}`.

`lab <target> help` lists the standard verbs below in order (those a target
leaves out as `unsupported`), then the target's own verbs under
`<target> also:`.

A verb returns a plain object. `result.exitCode` sets the exit code with the
result still printed; `throw` an Error with `.exitCode` (and optionally
`.result`) to fail; `lib/cli.mjs` `fail(message, code, result)` builds one. A
verb with `lease: false` (a host-only build) runs without the device. Verbs a
target leaves out exit 3. Shared result shapes:

| verb             | result                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `shot`           | `{path, width, height}`                                                                                   |
| `tree`           | `{viewport, safeArea, nodes: [{id, type, text?, x, y, width, height, clipped, visible, parent?}]}`        |
| `perf`           | `{seconds, frames, fps, frameTimeMs: {p50, p90, p99, max}, missedFrames, source}`, raw capture in scratch |
| `perf` (Android) | adds `contentFps`, `missedContentFrames` (frames lost at the content's own rate)                          |
| `idle`           | `{seconds, framesDrawn or wakeups, baseline, pass}`                                                       |
| `mem`            | `{totalBytes?, textureBytes?, jsHeapBytes?, raw}`                                                         |

`tree --overflow` adds `overflow` (the nodes cut by a clip or the screen) and
exits 1 when it is not empty.

## Roku

The owner's Roku TV named by `ROKU_DEV_IP` and `ROKU_DEV_PASSWORD` in the device
file. Device I/O reuses `packages/platform/cli/roku-device.mjs`; trace analysis
reuses `tests/performance/analyze-roku-perfetto.mjs`; JPEG decoding reuses
`tests/roku-device/image.mjs`. All ECP requests go through one queue (app-ui at
least 200 ms apart, screenshots 500 ms). Outputs below are from a TCL 50S435 on
Roku OS 16.1.4 with the gallery app, run on 2026-12-24.

**status**

```text
$ lab roku status
model: TCL 50S435
os: 16.1.4 build 1213
uiResolution: 1080p
powerMode: PowerOn
developerMode: true
ecpMode: enabled
hermesBytecode: 96
activeApp: {"id":"562859","title":"Roku Dynamic Menu"}
devApp: {"title":"[lab] Solid Host","version":"1.0.1","lab":true}
labPoweredOn: true
ownerApp: {"title":"<owner app>","version":"<version>","lab":false,"at":"2026-12-24T20:05:58.677Z"}
```

`ownerApp` is the first non-lab app the lab found in the developer slot.

**up / down**

`up` sends PowerOn when the TV is in standby (`Ready` on this TV) and records
that in the state file; `down` presses Home if the dev app is in front and puts
the TV back in standby only if the lab woke it (it fails, and keeps the record
for another try, if the TV stays on). `install`, `launch`, `key`, `text`,
`perf` (Perfetto) and `idle --baseline` do the same as `up` first: an ECP launch
or a sideload powers a TV in standby on by itself, so the lab wakes it on
purpose and remembers it. End a session with `down`.

```text
$ lab roku up                  # from standby
[lab roku] the TV is in standby (Ready); powering it on (roku down puts it back)
powerMode: PowerOn
was: Ready
poweredOn: true
ms: 56

$ lab roku up                  # already on
powerMode: PowerOn
poweredOn: false

$ lab roku down
powerMode: Ready
actions: ["standby"]
devApp: {"title":"[lab] gallery-roku","version":"1.0.1","lab":true}
ownerApp: {"title":"<owner app>","version":"<version>","lab":false,"at":"2026-12-24T20:05:58.677Z"}
```

**build** (no lease; it does not touch the device)

Runs `solid-platform build roku` (this checkout's CLI, on Node 24) in an app
made by `solid-platform init` (any directory with a solid-platform config),
installing its dependencies first if it has none, then writes a ZIP whose
manifest title is `[lab] <title>` and which carries
`smp_lab_build=<agent> <time> <commit>`, so a lab build in the dev slot is
recognisable. The build's own output goes to stderr.

```text
$ lab roku build /var/tmp/smp-lab/review-lab-core/starter    # fresh from init
... (pnpm install, rk build output)
artifact: /var/tmp/smp-lab/review-lab-core/roku/starter-lab.zip
title: [lab] starter
version: 1.0.1
bytes: 281146
files: 52
ms: 11437
```

The gallery used for the outputs below was built the same way from the
scaffold `apps/gallery/build.mjs --roku` leaves (see Gotchas).

**install**

The developer slot holds one app. The first install under a lease records the
app it replaces in `/var/tmp/smp-lab/state/roku.json` and says so once:

```text
$ lab roku install /var/tmp/smp-lab/lab-core/roku/gallery-roku-lab.zip
[lab roku] the developer slot holds "[lab] Solid Host" 1.0.1 (a lab build); this install replaces it (recorded in /var/tmp/smp-lab/state/roku.json)
installed: {"title":"[lab] gallery-roku","version":"1.0.1","lab":true}
replaced: {"title":"[lab] Solid Host","version":"1.0.1","lab":true}
artifact: /var/tmp/smp-lab/lab-core/roku/gallery-roku-lab.zip
ms: 1492
```

It only sideloads: it never runs genkey, packages or deletes anything else.

**launch / stop**

`launch` waits until the dev app is in front and answers app-ui (`--timeout`,
default 30s). `--arg` passes launch parameters. app-ui answers as soon as the
scene exists, which can be seconds before the app has drawn its first screen
(the gallery keeps drawing for about 4 s more). `stop` presses Home only when
the dev app is in front.

```text
$ lab roku launch --arg contentId=demo
app: {"id":"dev","title":"[lab] gallery-roku"}
params: {"contentId":"demo"}
readyMs: 7809

$ lab roku stop
activeApp: {"id":null,"title":"Roku"}
stopped: true

$ lab roku stop                # nothing to stop (TV in standby here)
activeApp: {"id":"562859","title":"Roku Dynamic Menu"}
stopped: false
```

**key / text**

Key names are the remote's (`Up Down Left Right Select Back Home Play Rev Fwd
Info InstantReplay Search Enter Backspace`), with `keydown:K`, `keyup:K` and
`wait:ms` steps; `--hold ms` holds each key, `--gap` sets the pause between keys
(150 ms). `text` sends one `Lit_` key per character.

```text
$ lab roku key Down Down Up
keys: ["Down","Down","Up"]
ms: 580

$ lab roku key keydown:Right wait:800 keyup:Right
keys: ["keydown:Right","wait:800","keyup:Right"]
ms: 1145

$ lab roku text ab1
typed: 3
```

With the host fixture app, the console showed `HOST KEYEVENTS keyup Lit_a`,
`Lit_b`, `Lit_1` for the `text`, and `keyup ArrowRight` after the hold.

**shot**

```text
$ lab roku shot
path: /var/tmp/smp-lab/lab-core/roku/shot-2026-12-24T20-31-26-241Z.png
width: 1920
height: 1080
source: jpg

$ lab roku shot                # Home in front
lab: Roku screenshots show only the developer app; "Roku" is in front.
(exit 1)
```

**tree**

app-ui as boxes in screen pixels of the 1920x1080 canvas. `id` is the node's
`name`, else a path like `s57/Label[1]`; `clipped` means part of the node is
cut by an ancestor's clip or the screen; `visible` folds in ancestors'
visibility and opacity. The raw XML is saved (redacted) next to the result.

```text
$ lab roku tree --overflow --json > tree.json
(exit 1)
```

```json
{
  "viewport": { "width": 1920, "height": 1080 },
  "safeArea": { "top": 0, "right": 0, "bottom": 0, "left": 0 },
  "nodes": [
    {
      "id": "BaseAppScene",
      "type": "BaseAppScene",
      "x": 0,
      "y": -272,
      "width": 1920,
      "height": 1781.7,
      "clipped": true,
      "visible": true
    },
    {
      "id": "BaseAppScene/Poster[0]",
      "type": "Poster",
      "x": 0,
      "y": 0,
      "width": 1920,
      "height": 1080,
      "clipped": false,
      "visible": true,
      "parent": "BaseAppScene"
    },
    "... 511 more"
  ],
  "overflow": [
    {
      "id": "s57/Label[1]",
      "type": "Label",
      "text": "N",
      "x": 89.6,
      "y": 280,
      "width": 38,
      "height": 66,
      "clipped": true,
      "visible": true,
      "parent": "s57",
      "clip": "s54",
      "outside": { "left": 0, "top": 0, "right": 0, "bottom": 2 }
    },
    "... 54 more"
  ],
  "raw": "/var/tmp/smp-lab/lab-core/roku/app-ui-2026-12-24T20-31-27-882Z.xml",
  "exitCode": 1
}
```

That gallery screen has 513 nodes, 260 visible. Of its 55 overflow entries, 26
are decorative rectangles cut on purpose by their card's clip, 23 are one-letter
initials cut by 2 px at the bottom of their card, and 6 are album titles in the
bottom rail cut by 16.47 px by the page clip `s5`. `clip` names the clipping
ancestor and `outside` says by how many pixels the node crosses it.

**perf**

By default perf records a Perfetto trace: it leaves the dev app, enables tracing,
relaunches the app, waits for app-ui, waits until the screen has drawn nothing
for a second (`--settle`, at most 10 s; `settledMs` says how long that took),
then sends `--keys` and records `--seconds`. Frame times are the device's
`render` + `swapBuffers` slices on `RenderThr:Main`; `missedFrames` counts the
vsyncs (16.67 ms) each frame overran. `intervalMs` is the time between frames,
leaving out idle gaps over 250 ms. `traceWindow` is where the window lies in the
trace (seconds from its start), for the Perfetto UI. Without
`trace_processor_shell` (or with `--source ecp`) it samples ECP
`graphics-frame-rate` on the running app instead and has no frame times. When
the TV refuses Perfetto (the enable request fails) or the trace session fails
after perf has left the app, it relaunches the app, waits for it to settle and
samples ECP, with a `note` saying so; `--source perfetto` turns that into an
error (exit 1), the app back in front. Both
report the channel's CPU time (`chanperf`) and SceneGraph rendezvous count
(`sgrendezvous`) over the window. `seconds` is the window measured, which
includes reading those counters at its end (about a second on this TV).

```text
$ lab roku perf --seconds 6 --keys Down,Down,Up,Up
seconds: 7.09
frames: 42
fps: 5.92
frameTimeMs: {"p50":19.03,"p90":21.28,"p99":25.79,"max":25.79}
intervalMs: {"p50":20.01,"p90":22.48,"p99":30.56,"max":30.56}
missedFrames: 34
cpuMs: 590
rendezvous: 0
settledMs: 4576
source: perfetto render+swapBuffers on RenderThr:Main (Perfetto v59.1-1e9c61e98 (1e9c61e9844affd7dccd3d42d9ea9f3a3d10cf6d))
traceSeconds: 13.54
traceWindow: [5.94,13.03]
trace: /var/tmp/smp-lab/review-lab-core/roku/perf-2026-12-24T20-57-59-824Z.perfetto-trace
traceBytes: 47590
out: /var/tmp/smp-lab/review-lab-core/roku/perf-2026-12-24T20-57-59-499Z.json

$ lab roku perf --source ecp --seconds 5 --keys Down,Down,Up,Up
seconds: 5.05
frames: 43
fps: 8.51
frameTimeMs: null
missedFrames: null
maxFps: 40.87
cpuMs: 490
rendezvous: 0
source: ecp graphics-frame-rate, 1 s samples
out: /var/tmp/smp-lab/review-lab-core/roku/perf-2026-12-24T20-51-50-363Z.json
```

The gallery draws only while keys move focus, so `fps` (frames over the window)
is low. On the pacing fixture's animation case (`--arg contentId=pacing --arg
case=animation --arg seconds=40 --seconds 10`) the same verb gave 530 frames in
11.09 s (47.77 fps), p50 18.89 ms, p99 22.18 ms. An endless animation never
settles: it waits the full `--settle` first and the result says
`note: still drawing when the window began`.

**idle**

Samples the settled dev app (after `--settle`, default 5 s) and passes when its
frame rate is at most `max(baseline, 0.1) + 0.05` fps and its CPU time at most
1% of the window.
`--baseline` measures the Home screen and stores it in the state file.

```text
$ lab roku idle --baseline --seconds 8
baseline: {"fps":0,"meanFps":0.25,"seconds":8.02,"os":"16.1.4","at":"2026-12-24T20:33:12.966Z"}
samples: [0,2,0,0,0,0,0,0]

$ lab roku idle --seconds 10
seconds: 10.05
framesDrawn: 0
meanFps: 0
maxFps: 0
cpuMs: 40
rendezvous: 0
baseline: {"fps":0,"meanFps":0.4,"seconds":10.02,"os":"16.1.4","at":"2026-12-24T20:18:06.371Z","source":"home screen, measured"}
limits: {"fps":0.15,"cpuMs":101}
pass: true
samples: [0,0,0,0,0,0,0,0,0,0]
exitCode: 0
```

The pacing fixture's endless animation fails it: 379 frames, 47.02 fps, cpuMs
2200, `pass: false`, exit 1.

**mem**

`totalBytes` is the channel's memory from ECP `chanperf`; `textureBytes` is the
texture memory in use from the debug shell (`r2d2_bitmaps`), with the bitmaps
grouped by where they came from. The dump is saved (redacted).

```text
$ lab roku mem
app: [lab] gallery-roku
totalBytes: 42520576
textureBytes: 72937472
raw:
  {
    "chanperf": { "used": 42520576, "anon": 23166976, "file": 19062784, "shared": 290816, "limit": 351272960 },
    "textureMemory": { "used": 72937472, "available": 10948608, "max": 83886080 },
    "bitmaps": 231,
    "bitmapBytesByKind": { "system": 12840960, "packages": 315392, "rokuCdn": 59387904, "other": 393216 },
    "fontTextures": ["Roboto-Regular-24 pkg:/fonts/Roboto-Regular.ttf", "... 15 more"],
    "file": "/var/tmp/smp-lab/lab-core/roku/mem-2026-12-24T20-32-04-867Z.txt"
  }
note: textureBytes is the texture memory in use on the UI graphics instance. ...
```

**logs**

Reads the BrightScript console (port 8085) for `--seconds`, or until Ctrl-C with
`--follow` (lines go to stdout as they come). Lines are redacted and saved.

```text
$ lab roku logs --seconds 5
seconds: 5.01
lines: 0
skippedReplay: 8
file: /var/tmp/smp-lab/lab-core/roku/logs-2026-12-24T20-32-04-951Z.txt
tail: []
```

With the pacing fixture running, 12 s gave 43 lines, among them its
`PACING SAMPLE`, `SUMMARY` and `DONE` lines.

`--since` is not available: the console keeps no history beyond the replay
(`--replay` keeps it), so `logs --since 1m` is a usage error (exit 2).

Not supported on Roku (exit 3): `tap`, `swipe`, `record`.

## Gotchas

- **ECP `graphics-frame-rate` is the average since the previous query**, not a
  fixed window: the first answer after a pause is diluted or inflated. The lab
  primes one query, then integrates `fps x interval` using the device's own
  `<timestamp>`.
- **app-ui `bounds` are in the parent's coordinates** with the node's own
  translation, scale and rotation applied; `clippingRect` is in the node's own
  coordinates and clips its children, not itself. A group's bounds are the union
  of its children (the scene above is 1781.7 px tall), so `--overflow` reports
  only drawing nodes (Poster, Label, Rectangle, ...), never groups.
  `inheritParentTransform="false"` places a node in screen coordinates.
- **Texture memory is shared with the Home screen.** Its cached artwork
  (`rokuCdn`, about 59 MB here) stays loaded while a channel runs, so
  `textureBytes` is not the app's; `bitmapBytesByKind.packages` is the closest
  per-app figure. `loaded_textures` needs the dev process selected (`target <n>`)
  and lists only font glyph textures; bitmaps say "Not implemented".
- **The debug shell (8080) greets with the TV's serial and address.** The lab
  drops that line before anything is kept.
- **Screenshots exist only for the dev app.** With Home in front the developer
  installer returns no image, so `shot` refuses first. They are JPEG; the lab
  writes PNG.
- **The console replays** what the previous app printed for about 1.5 s after a
  client connects, and takes one client at a time. `logs` drops the replay
  unless `--replay`; it conflicts with any other tool reading the console.
- **Perfetto is read at channel start.** `perf` therefore relaunches the dev app
  (its state is gone). ECP has an enable endpoint and no disable one.
- **Neither end of a Perfetto trace marks the window.** Tracing starts with the
  channel, not with the session, and the device flushes once a second, so the
  trace's end is the last flush (up to a second before the session closed). The
  lab places the window with the trace's REALTIME clock snapshot and the TV's
  own clock read over ECP at the window's start (the first `keyEvent` lands
  about 50 ms after it), and keeps the session open 1.2 s after the window so
  its last events arrive. Placing it at the trace's end pulled a second of
  startup frames into the window.
- **ECP launch and sideload wake a TV in standby** by themselves. The lab wakes
  it first and records it, so `down` restores standby.
- **app-ui answers before the app has drawn.** On a warm relaunch the gallery
  answered after about 1 s and drew its first screen for 3 more seconds; a key
  script sent then measured startup (6 frames, p90 191 ms). `perf` waits for
  the screen to go quiet instead of a fixed pause.
- **The Home screen is not idle**: it rotates promotions (0.25 to 0.93 fps on
  average across runs). The baseline is the median of per-second samples.
- **`chanperf` answers FAILED when no channel runs**, and `idle` refuses unless
  the dev app is in front.
- **The developer slot holds one app.** The lab cannot restore what `install`
  replaced (it has no package for it); it only records title and version.
- **`apps/gallery/build.mjs --roku` failed** (ENOENT on
  `targets/roku/nativescript.config.ts`); the gallery used above was finished by
  hand (fonts copied, dependencies installed) before `lab roku build`.
- **The pacing fixture's animation ran at about 48 fps on OS 16.1.4** (481
  frames in 10 s, ECP 47.95 fps), where `docs/performance.md` records about 60
  on 16.0.4.

## Tests

```sh
node --test scripts/lab/tests/*.test.mjs
```

CI runs them in the unit job (`.github/workflows/test.yml`); they need no
device, only util-linux `flock`. `core-lease` runs real child processes against
one lease (waiting, FIFO order, a killed holder reclaimed, TTL expiry,
`--wait 0`, reentry). `core-cli` runs `lab.mjs` end to end without a device
(help per target with its extra verbs, `doctor --no-devices`, the shared option
parser and `exec`); `roku` covers the app-ui geometry, ECP and debug-shell
parsing, the request queue, key scripts, the manifest stamp, the ZIP writer,
frame statistics on fixtures and the Perfetto-refused fallback against a fake
TV; `android` and `desktop` are described in their READMEs.
