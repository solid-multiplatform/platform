# Lab: desktop and Windows targets

`node scripts/lab/lab.mjs desktop <verb>` runs the desktop runtime (`solid-desktop`: Hermes, SDL3, GL) on Linux; `node scripts/lab/lab.mjs windows <verb>` runs the CI-built Windows runtime in the Windows 11 VM. Both are target modules of `lab.mjs` (`targets/desktop.mjs`, `targets/windows.mjs`, helpers in `lib/desktop.mjs`, tests in `tests/desktop.test.mjs`: `node --test scripts/lab/tests/desktop.test.mjs`). `lab` below stands for `node scripts/lab/lab.mjs`, run from the repository root. Set `LAB_AGENT` to one name for all of your calls: the display, the running app and the build live in your scratch directory (`/var/tmp/smp-lab/<agent>/<target>`), and a new agent id means a new, empty session (the default id is the parent process, which differs between shells). `lab desktop help` and `lab windows help` list every verb (`resize` and `wheel` under `also:`); argument errors exit 2 before a display or the VM is asked anything. The desktop device (and lease) is `desktop-<agent>`, so agents never queue for each other; `windows-vm` is one VM shared by all.

## Linux desktop

Every agent gets its own display: a private Xvfb (the first free display from `:90`; a display is taken only when its X lock file holds this agent's server, so agents that start at once get different ones) with openbox, no decorations and no key bindings, so agents never wait for each other and nothing reaches the owner's KDE session. Every X program the target runs gets `DISPLAY=:<lab display>`, `SDL_VIDEODRIVER=x11`, `LIBGL_ALWAYS_SOFTWARE=1`, and neither the owner's Wayland socket nor the owner's session or system bus. The app's home, data, config and runtime directories are in the scratch directory.

GL is Mesa's software rasterizer (llvmpipe) on a display without vertical sync. Frame times and frame costs are only comparable with other runs on this machine under the same conditions, never with a GPU, a phone or a TV.

```sh
export LAB_AGENT=me
lab desktop up [--size 1920x1080] [--scale 2]   # default 1280x720 at scale 1
lab desktop build apps/gallery                   # cargo build of the runtime from this checkout (~40 s cold, ~13 s after a Rust change), then the app bundle
lab desktop launch                               # window filling the display, after its first frame
lab desktop key down down select back            # Escape is Back on a keyboard
lab desktop tap 16 254                           # window pixels; held 60 ms
lab desktop swipe 900 470 400 470 400            # mouse drag over 400 ms, a move every 16 ms
lab desktop wheel 700 470 3                      # 3 notches down (negative up), optional dx
lab desktop text 'Hello'
lab desktop resize 800 600                       # responsive layout and overflow; at most the display size
lab desktop shot out.png [--settle] [--root]
lab desktop tree [--overflow]
lab desktop perf --seconds 5 [--keys right,right,left --gap 300]
lab desktop idle --seconds 5 [--settle 5]
lab desktop mem | logs [--since last] [--tail N] [--follow] [--stats] | record out.mp4 --seconds 5
lab desktop stop | status | down
```

- `up` also starts a session bus of the lab's own with the AT-SPI accessibility bus and its registry, accessibility switched on (`--no-a11y` leaves it out). The app's D-Bus services see only that bus: no notification, keyring or NetworkManager of the owner's.
- `build <appDir>` takes the entry and assets from the app's `build:desktop` script (`--entry`, `--assets` override), bundles into the scratch directory and makes it what `launch` runs. `install <app.js | app.hbc | dir> [--runtime path]` chooses something else.
- `launch` waits for the window, for the first frame and for the scene to stop drawing (`settled`), then resizes the window to the display and waits again. `--no-fit` keeps the size the app asked for; `--title-bar=custom` and `--arg <value>` are passed to the runtime.
- `shot` captures the app window (`import -window`), or the whole display with `--root`, as PNG at the window's pixel size.
- `perf` and `idle` read the runtime's counters (below). `perf` reports `frames` (presents), `fps`, `frameTimeMs` (start-to-start interval between a frame and the one it asked for: p50/p90/p99/max), `workMs` (a frame's start to the end of its present), `missedFrames` (intervals over 1.5 display periods) and saves the raw line. With `--keys` it presses those keys during the window, because a lone `key` verb would queue behind `perf`'s lease. `idle` first waits until neither a frame nor a wake of the loop happened for 300 ms (at most `--settle` seconds, default 5), then measures `--seconds`; it fails (exit 1, result attached) unless the app ran no frame, drew none and its loop woke at most once (the allowance of the host's own idle tests). A timer that wakes the loop without drawing fails it: that is scheduling while idle. It also lists the threads that woke (from `/proc/<pid>/task/*/status`), leaving out the stats thread.
- `tree` reads the app's accessibility tree from AT-SPI: the nodes that have semantics (a role, a label), in window pixels (device pixels: at `--scale 2` a node the app declares 400x200 is 800x400). `--overflow` lists visible nodes whose box leaves the window and exits 1 if there is one. AT-SPI reports no clipping, so `clipped` is always false and only the window is checked; nodes without semantics (plain views and text) are absent.
- `mem` is `VmRSS` and friends from `/proc`. Texture and JS heap bytes are not exposed by the runtime.
- `logs` is the app's standard output and error since launch; `--since last` shows only what is new since the previous `logs`. The `SOLID_STATS` lines the lab's own questions produce are left out unless `--stats`.
- `record` is ffmpeg's `x11grab` of the display at 30 fps.

### The runtime's counters

With `SOLID_DESKTOP_STATS=1` (the lab always sets it) the runtime prints one line on SIGUSR1 and one as it exits, each covering the time since the previous line:

```
SOLID_STATS {"ms":5040.1,"wakeups":579,"frames":289,"presents":289,"missed":0,"periodMs":16.67,"intervalMs":{"count":288,"p50":17.50,...},"workMs":{...}}
```

The signal is taken by a thread of its own that waits in `sigwait`, so asking does not wake the event loop and does not change what `idle` measures. Without the variable nothing is recorded, no thread starts, and SIGUSR1 keeps its default action (it ends the process), so `launch` checks that the runtime has the support before it relies on it. A runtime without it (an older CI artifact) launches, but `perf`, `idle` and `settle` are unavailable. `packages/host-desktop/native/src/stats.rs`; tested by `native/tests/run.sh`.

### Known behaviour seen through the lab

- A press and release that reach the runtime in the same turn of its loop (`xdotool click` on Xvfb) arrive in JavaScript as two `pointerdown`/`pointerup` pairs; 100 ms apart they arrive once. `tap` holds the button 60 ms, as a hand does.
- A window resize that arrives while the app starts (before its first frame) is not followed by the scene: it keeps drawing at the old size in a corner of the window (3 of 3 runs at 1920x1080). `launch` therefore resizes after the first frame. A later resize is followed.
- The gallery's semantics nodes report a 0x0 box at 0,0 in `tree` after launch: their bounds are read when they are registered, before layout. After moving between screens some get boxes, but most do not match the screenshot (the search pill drawn at 1031,31 114x46 is reported at 1152,114 140x2) and none change when the window is resized. `tree --overflow` on the gallery is therefore not meaningful yet; on `packages/host-desktop/tests/a11y/app.ts` every box equals the bounds the app declares.
- On a display without vertical sync, frames are paced by the clock on an ideal timeline (`packages/host-desktop/native/src/pacing.rs`): an animation runs at 60 fps (16.7 ms intervals). Runtimes before it started each frame a wake latency late and ran at about 57 fps (17.5 ms).

### Measured through the integrated tool

From a cold start on 2026-12-24 (agent `lab`, display `:90`, apps/gallery): `up` 0.4 s; `build` 54 s with a cold cargo build (52.6 s, while a Gradle build ran) plus a 1.4 s bundle; `launch` settled in 0.99 s; `key` 3 keys 0.5 s, `tap` 0.1 s, `swipe` of 400 ms 0.47 s, `wheel` 0.2 s, `text` 0.1 s; `resize 800 600` settled in 0.67 s; `shot --settle` 0.56 s. On the home screen `idle --seconds 5`: 0 frames run, 0 drawn, 0 loop wakeups, pass. On the Performance screen (tap 16 254) `perf --seconds 4`: 231 frames, 57.2 fps, frame time p50 17.4 / p90 17.9 / p99 22.2 / max 27.6 ms, 1 missed; `idle` there fails (exit 1): 233 frames, 465 loop wakeups in 4 s. `mem`: 245 MiB RSS, 153 MiB PSS. `tree --overflow` 11 nodes, 0 overflow (see the 0x0 boxes above). `down` 0.2 s, no Xvfb, openbox or bus left.

## Windows VM

The libvirt session domain `tauri-video-win11` (Windows 11 Pro, 6 vCPU, 10 GB, QXL video with no GL, user networking with host port 2222 to the guest's OpenSSH) is usable. What was found on 2026-12-24:

- `virsh -c qemu:///session start` boots it to the logged-in desktop of the account `codex` (autologon) in 15 to 50 s; OpenSSH for Windows 9.5 answers on `localhost:2222`. The `winvm` alias in `~/.ssh/config` names user `v`, which the guest rejects; as `codex` both the workstation's default key and the key in `/mnt/ALPH/vms/tauri-video-win11-access/` are accepted. `LAB_WINVM_USER`, `LAB_WINVM_HOST` and `LAB_WINVM_DOMAIN` override the defaults.
- Installed: Node, Git, `tar`, the MSVC runtime (`vcruntime140.dll`, `msvcp140.dll`), Edge 151. The display adapter is "Microsoft Basic Display Adapter". Edge ships no `libEGL.dll`/`libGLESv2.dll`, so ANGLE comes from the workspace's pinned Playwright Chromium (the win64 headless shell, revision from `playwright-core/browsers.json`): `libEGL.dll`, `libGLESv2.dll`, `vk_swiftshader.dll`, `vk_swiftshader_icd.json`, `vulkan-1.dll` beside the executable, with `SDL_OPENGL_ES_DRIVER=1`, `SDL_EGL_LIBRARY`, `ANGLE_DEFAULT_PLATFORM=swiftshader` and `VK_DRIVER_FILES`, as CI's `windowed.mjs` does.
- With those, the CI artifact `solid-desktop-win32-x64` of run 47803022956 (main@097bbbb) runs `--headless`, presents the first frame of `first-frame.js` (`--first-frame-exit` printed `first frame presented`, exit 0) and draws the gallery.
- A program started over ssh runs in session 0, which has no desktop. A scheduled task with `/it` (`schtasks /create /tn smp-lab-run /sc once /st 00:00 /it /tr ...`, then `schtasks /run`) starts it in the console session. Its trigger is midnight, already past (schtasks warns "Task may not run because /ST is earlier than current time" and creates it), so it never fires by itself; a 23:59 trigger would have started a second instance at 23:59. `launch` deletes the task as soon as the app runs (the app keeps running), and `stop` deletes it again. `taskkill` without `/f` cannot close that window from session 0.
- `virsh screenshot` works without any guest cooperation (1280x800 PNG). So do keys and text (`virsh send-key --codeset linux`, US layout) and the pointer (QMP `input-send-event` on the guest's USB tablet, absolute coordinates): all three were checked against an app that prints every input event it gets.

Nothing is installed in the guest: `install` copies files into `%TEMP%\smp-lab` only. `down` is an ACPI shutdown and never `virsh destroy`; there are no snapshots and the domain's disks are not changed (the guest writes to its disk as it runs).

```sh
lab windows up                      # start, wait for ssh and the console session
lab windows build apps/gallery      # newest successful desktop-runtime run on main (or --run <id>), ANGLE, app bundle
lab windows install && lab windows launch
lab windows shot out.png            # the guest screen
lab windows tap 16 270 | swipe ... | wheel 700 480 3 | key down select | text abc
lab windows logs | mem | idle --seconds 5
lab windows stop && lab windows down
```

Coordinates are guest screen pixels; the window's client area starts below its title bar. A swipe sends a move every 33 ms (each `virsh` call takes about 20 ms), each at its time, so it lasts about the `ms` asked for. `idle` on Windows is measured inside the guest (the CI runtime has no SIGUSR1 there): the process's CPU time and the context switches of each of its threads over the window. It passes under 20 ms of CPU per second and at most one thread wakeup: a settled gallery used 0 ms and woke no thread in 4 s, its animated screen used 6.5 s of CPU in 4.5 s, and a script with a 200 ms interval that never draws used 0 ms but woke its main thread 21 times in 3 s (fail). `perf` and `tree` are unsupported: there are no frame counters to read from outside (the at-exit stats line needs a graceful exit, which session 0 cannot ask for) and no accessibility adapter on Windows.

`idle` waits a fixed `--settle` (default 2 s), not for a quiet scene. Right after `launch` the gallery is still retrying its missing Lato font on timers: `idle --seconds 4` then failed with 0 ms of CPU and 5 wakeups of one thread, and passed (0 ms, 0 wakeups) a few seconds later. Give it `--settle 10` after a launch.

Through the integrated tool from a shut-off VM (2026-12-24): `up` 34.8 s; `build apps/gallery` 23 s with the downloads, 2.9 s from the cache; `install` 2.4 s; `launch` 6.2 s, the task gone afterwards and the app still running; `shot` 0.1 s (1280x800, gallery drawn); `mem` working set 67 MiB, private 130 MiB, 17 threads; `stop` 0.6 s; `down` by ACPI 6.5 s, the domain shut off with no snapshots.
