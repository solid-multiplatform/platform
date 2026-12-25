# Desktop runtime

One executable for Linux, Windows and macOS: the Hermes JavaScript engine, an SDL3 window and a GL surface for the scene. There is no Node.js and no browser in it.

It runs an app: `solid-desktop app.js` opens a window and draws a Solid scene with the WebGL backend of `@solid-multiplatform/renderer`, unchanged, inside Hermes. Linux is the only system tested end to end with a window. macOS arm64 and Windows x64 (MSVC) build and pass the headless tests in CI; drawing there is preview (see "Platforms").

## What it does

| Question                       | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Can a Rust host embed Hermes?  | Yes. Hermes (branch `static_h`) links statically; the only C++ is about 100 lines that create the VM and call two entry points Hermes declares in C++. Everything else goes through Hermes' own Node-API implementation, which is plain C.                                                                                                                                                                                                                                 |
| Does the renderer run in it?   | Yes, as written. The context is OpenGL ES 3 on every system, so the renderer's WebGL 1 shaders compile without rewriting. The shared fixture (panel, boxes, MSDF text) matches Chromium's WebGL at every probed pixel; text cells differ by at most one level out of 255.                                                                                                                                                                                                  |
| Size                           | 10.6 MB stripped on Linux x64, with the JavaScript compiler, the PNG, JPEG, WebP and GIF decoders and a SIMD resampler (0.6 MB for GIF and the resampler), the HTTPS client (rustls, about 1.9 MB of it), and accessibility, notifications, connectivity and secure storage (3.1 MB together, most of it the D-Bus client they share); 7.5 MB without those four (`--no-default-features`). SDL3 is a shared library in these; linked in it adds 2.6 MB ("Packaged apps"). |
| Start-up                       | From bytecode the fixture's first frame is presented 61 ms after `main()` starts, from source 130 ms: compiling 650 KB of JavaScript takes about 70 ms, minified or not. 49 ms of either is the window and a software GL context on the test display; without a window it is 2 ms.                                                                                                                                                                                         |
| Idle behaviour                 | The loop blocks until the system, a timer or a worker has something for it. Two seconds of the settled fixture: 1 wakeup (the timer that ended the test), 0 frames, 0 presents. See "Idle" below for the one wake SDL itself adds.                                                                                                                                                                                                                                         |
| A frame                        | Redrawing the fixture costs 0.07 ms of JavaScript and GL calls. A call through the binding costs about 45 ns.                                                                                                                                                                                                                                                                                                                                                              |
| Language level                 | Classes with private fields, promises, async functions and `WeakRef` run as written. `Intl` is absent; `URL`, `TextDecoder`, `fetch` and the like are supplied by the host package (`../src/web`, over `@solid-multiplatform/platform/web-standard`).                                                                                                                                                                                                                      |
| Is an interpreter fast enough? | On a stand-in for per-frame scene work (transform update and quad batching), Hermes takes 0.26 ms for 2,000 nodes and 1.06 ms for 8,000. V8 with its JIT takes 0.02 and 0.08 ms; V8 without a JIT, which is what iOS and tvOS run, takes 0.41 and 1.63 ms.                                                                                                                                                                                                                 |

The numbers are from `tests/measure.mjs` in the package above, on a virtual display with Mesa's software rasterizer.

Node-API matters beyond the host's own functions: Hermes can load Node-API addons (`hermes_napi_load_module`), so a native plugin for the desktop target is an ordinary Node-API library in any language, without Node.

## Build

Needs Rust, a C++17 compiler, CMake, Ninja and either SDL3 development files or `--features static-sdl` (which compiles the SDL3 release bundled with the `sdl3-sys` crate, so nothing has to be installed).

```sh
git clone --depth 1 --branch static_h https://github.com/facebook/hermes
cmake -S hermes -B hermes-build -G Ninja -DCMAKE_BUILD_TYPE=Release -DHERMES_ENABLE_INTL=OFF
ninja -C hermes-build hermesvm hermesNapi

HERMES_SRC=$PWD/hermes HERMES_BUILD=$PWD/hermes-build cargo build --release
bash tests/run.sh
```

`build.rs` compiles the glue, and Hermes' one-file bytecode compiler entry point, with the flags of a default Release configuration of Hermes; they decide the layout of VM classes, so a differently configured Hermes needs them changed there. The one platform difference is `HERMESVM_INDIRECT_THREADING`, which Hermes enables only where the compiler has computed goto (GCC and Clang, not MSVC); `build.rs` follows the same rule.

### Platforms

|                | Linux x64                              | macOS arm64                                            | Windows x64                                                                                  |
| -------------- | -------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Build          | `cargo build --release --locked`       | `cargo build --release --locked --features static-sdl` | `cargo build --release --locked --features static-sdl` (MSVC, in a Developer Command Prompt) |
| Link libraries | libstdc++, pthread, dl, m              | libc++, libc++abi, CoreFoundation, Foundation          | msvcprt, winmm, psapi, dbghelp, advapi32, user32, shell32, ole32, ws2_32                     |
| SDL drivers    | Wayland, X11, KMSDRM, offscreen, dummy | Cocoa                                                  | Win32, WGL, D3D, EGL                                                                         |

The scene asks for an OpenGL ES 3 context. A macOS window uses ANGLE via SDL's Cocoa EGL backend. Set `SDL_EGL_LIBRARY` and `SDL_OPENGL_LIBRARY` to the EGL and GLES libraries. Windows can use a native WGL ES profile or ANGLE, which SDL selects with `SDL_OPENGL_ES_DRIVER=1`. A `--headless` run needs no GL driver.

Accessibility (AccessKit/AT-SPI), notifications and connectivity are D-Bus services and exist only on Linux; on macOS and Windows those features are accepted by Cargo but install nothing, and the host omits `__solid.a11y` and the `notifications` and `connectivity` services. `system.info().osVersion` is absent on Windows.

`tests/run.sh` runs the headless scripts everywhere. Its two windowed tests use `xvfb-run` on Linux. macOS and Windows CI run those tests with `tests/windowed.mjs`, using the ANGLE libraries from the workspace's pinned Playwright Chromium.

## Run

```sh
solid-desktop app.js              # source, or bytecode: it tells by the file
solid-desktop --script app.js myapp://open/7   # the same, with the app's arguments
solid-desktop --headless job.js   # no window, no GL
solid-desktop --first-frame-exit app.hbc  # prints that a frame was presented, then ends
solid-desktop --window-size=1000x600 --min-window-size=640x400 app.hbc  # in layout units
solid-desktop --compile app.js app.hbc
solid-desktop --version           # the version and the commit it was built from
solid-desktop --diagnostics       # the commit, the SDL in it, linked how, with which video drivers
SOLID_DESKTOP_STATS=1 solid-desktop app.hbc   # frame statistics on SIGUSR1 and at exit
```

An app is one script. `../cli/bundle.mjs` makes it from an entry module (Node and esbuild at build time only) and, with `--bytecode`, compiles it with this executable. Assets are files next to the script: a relative path an app loads (`fonts/a.png`) is read from the script's directory, wherever that is. `../src` is the module the entry imports: the renderer's platform adapter over what this runtime provides.

What follows the script on the command line is the app's (`__solid.args`); the `links` service gives an app the first of them that is a URL.

The window opens at 1280 x 720 layout units, or at `--window-size`, with no minimum, or `--min-window-size` (a side of 0 has none). A packaged app's `resources/app.json` can set both (`{"window": {"width", "height", "minWidth", "minHeight"}}`), read before SDL starts; a flag wins over it. The window is created hidden. The runtime converts the size to window coordinates at the display's scale, and shrinks it with its proportions kept to fit the display's usable area. It then centres and shows the window before the script runs (`src/window.rs`, `open`). The minimum is converted the same way, kept within the usable area, and applied again when the display's scale changes.

`build.rs` records the commit (`git rev-parse --short=12 HEAD`) when the source is a checkout of this repository, and `unknown` otherwise (no git, or a packaged source tree inside another repository); `--version` prints `solid-desktop <version> <commit>` and `--diagnostics` a `commit` line.

With `SOLID_DESKTOP_STATS=1` the runtime counts loop wakeups, frames, presents, missed frames (an interval of an animation over one and a half periods) and histograms of frame interval and frame work, and prints one line `SOLID_STATS {"ms":..,"wakeups":..,"frames":..,"presents":..,"missed":..,"periodMs":..,"intervalMs":{"count","p50","p90","p99","max"},"workMs":{..}}` on SIGUSR1 (Unix) and as it exits; each line covers the time since the previous one. A thread of its own waits for the signal, so asking does not wake the loop. Without the variable nothing is recorded and no thread is started (`src/stats.rs`). The device lab reads this line; `../tests/perf` checks it.

## Packaged apps

Without a script named, the runtime runs `../resources/app.hbc` (or `app.js`) beside the directory its own executable is in, found through the system with links followed. That is the layout `../cli/package.mjs` writes (`packageDesktop()` in `../cli/index.mjs`):

```
<name>/bin/<name>           this executable
<name>/resources/app.hbc    the app, with its assets beside it
<name>/<appId>.desktop      the launcher entry (Exec=<name> %U, the URL scheme)
<name>/<appId>.png          the icon
<name>/README.txt           how to install it and what it needs
<name>-<version>-linux-x64.tar.gz
```

The directory runs from wherever it is put: nothing in it names a path, and the bytecode records the script as `app.js`. Windows packages use `bin/<name>.exe` with the same resources layout. macOS packages use a `.app` bundle with `Contents/MacOS` and `Contents/Resources`. Linux AppImage creation needs separate tooling.

`cargo build --release --features static-sdl` compiles SDL from source (the `sdl3-src` crate, with CMake) into the executable, with the X11 and Wayland drivers and without the parts nothing here calls: 13.3 MB stripped instead of 10.6 MB (10.2 instead of 7.5 without the default features), and nothing of SDL to install where the app runs. CI builds this one on every platform, runs a package of it on Linux and keeps the executables as the released runtimes. SDL then opens the system's libX11, libwayland and libEGL when it starts, as the shared library does. Without the feature a package's `README.txt` lists SDL 3 as a requirement.

The release carries one archive per platform, each with the executable at its root: `solid-desktop-linux-x64.tar.gz`, `solid-desktop-darwin-arm64.tar.gz` and `solid-desktop-win32-x64.tar.gz` (the `.exe` inside). Those names are Node's `<platform>-<arch>`, which is what `solid-platform add desktop none` asks GitHub for and where it puts the result (`prebuilt/<platform>-<arch>/`). Windows 10 1803 and later ship `tar.exe`, which is what the CLI extracts with.

`../cli/index.mjs` exports `doctorDesktop`, `buildDesktop`, `runDesktop` and `packageDesktop` for the platform's CLI. They find the runtime through `SOLID_DESKTOP_RUNTIME`, then `../prebuilt/<platform>-<arch>/solid-desktop` (CI's artifact), then a build from source when `HERMES_SRC`, `HERMES_BUILD` and cargo are there; that build adds `--features static-sdl` on macOS and Windows, so an app developer with a prebuilt runtime needs no compiler and no SDL.

A script that throws while it starts ends the process with status 1. Later errors (in a timer, a frame, a callback, or a promise rejection nothing handled) are written to standard error with their stack and the loop goes on.

## What JavaScript gets

- `setTimeout`, `setInterval` and their `clear` functions, `requestAnimationFrame`, `cancelAnimationFrame`, `queueMicrotask`, `performance.now`, `console` (`log`, `info`, `debug`, `warn`, `error`) and `print`. Timers set during a turn of the loop run in a later turn, so a chain of zero-delay timers cannot keep the loop from input and frames.
- `__solid.gl`: a WebGL-shaped context. What is bound, and what throws by name because it is not, is the table in `src/gl/table.rs`.
- `__solid.input.listen`: every event of a turn of the loop in one call (keys, text and composition, mouse, touch, pen, wheel, focus, resize and scale, close, quit, theme, locale, drops). `close` is the user's request, which the app may refuse: `SDL_HINT_QUIT_ON_LAST_WINDOW_CLOSE` is off, so closing the window does not also quit. `quit` is the system ending the app (a signal, the session, the macOS app menu). The events and the merging of moves are described in `src/input.rs`; the key names and codes in `src/keys.rs`.
- `__solid.text`: the system's text input and input method (`start`, `stop`, `area`), where user-perceived characters begin (`graphemes`), and where words begin and end (`words`, Unicode's word boundaries).
- `__solid.window`: its size in layout units and pixels with the display's scale, `setSize`, `setMinimumSize` (layout units), `setTitle`, `setCursor` (the system cursors `default`, `pointer`, `text`, `move`, `not-allowed`, `wait`, `crosshair`, each made on its first use and kept; `none` hides it; SDL is called only on a change), its state, the system theme, and the screen saver. `__solid.clipboard`: `read` and `write`.
- `__solid.system`: the machine (`info`, `power`, `locales`), `openURL`, and `reducedMotion`, the system's motion preference: `reducedMotion()` is the answer to the question the runtime asked on a thread of its own as it opened the window (waiting for it at most 200 ms after asking; `undefined` when it is later), and `reducedMotion(done)` asks again on a worker thread. On Linux it asks the desktop portal's Settings (`org.freedesktop.appearance reduced-motion`, then GNOME's `enable-animations`, then KDE's `AnimationDurationFactor`; `ReadOne`, or `Read` on a version 1 portal) with a 5 s limit, and answers false without a bus or a portal: the `reduced-motion` cargo feature, on by default, which shares the D-Bus client with accessibility. On Windows it reads `SPI_GETCLIENTAREAANIMATION`. On macOS it answers false. The host takes the answer at start, so the app's first frame has it, and asks again when the window gains focus or the theme changes (and at start when the first answer was late); nothing watches. `__solid.store` and `__solid.fs`: an app's settings file and its own directories, confined (`src/storage.rs`). `__solid.dialog`: the system's file dialogs.
- `__solid.http`: HTTP(S) requests on worker threads (`src/http.rs`), with `fetch`'s cache modes, redirects followed one exchange at a time, and limits that free a thread a server stops answering: 30 s to connect, 120 s for the headers, 60 s for any one read or write and 5 minutes for the whole body, sent or received; an asset load (`send`'s last argument: an image or a font atlas the renderer loads) also fails when one exchange has not ended in 30 s, its body included, the renderer's request timeout (`SOLID_DESKTOP_HTTP_TIMEOUTS_MS=connect,response,body[,read[,asset]]` replaces them when `SOLID_DESKTOP_TEST` is set; `read` is also the write limit). Asset loads wait behind every other request and run on at most four of the six request threads, so a wall of posters leaves two to the app's own requests. An aborted request that is still waiting for one of the six request threads never connects; one blocked in a read is held until data comes or a limit passes, since a blocking socket cannot be interrupted. `__solid.http.cache`: the app's HTTP cache (RFC 9111, `src/http_cache.rs`), off until the host calls `configure(id, { memoryBytes, diskBytes })` (32 MB and 256 MB by default): a least-recently-used tier of whole responses in memory and one on disk in `<cache home>/<id>/http`, one file per URL written on the file pool, which also deletes the least recently used files past the budget. Fresh responses are answered from it, stale ones with a validator are revalidated (`If-None-Match`, `If-Modified-Since`; a 304 arrives as the stored 200). `only-if-cached` never reaches the network: without a stored GET response (no cache, or another method) it is an error. Nothing runs between requests: the directory is read by the first write, on the file pool, and no timer or sweep exists. `clear(done)` empties both tiers; `stats()` says what they hold. Two requests for one URL at once both go to the network.
- `__solid.readFile`, `readText` and `decodeImage`: files and images, read and decoded on worker threads. A file or a response body reaches JavaScript as a copy the collector counts; a decoded image's pixels are not copied, and its `close()` frees them at once (on Linux the C library is told to give buffers of 1 MB or more back to the system then, not to keep them in its heaps).
- `decodeImage(bytes, options, done)` decodes PNG, JPEG, WebP and GIF (its first frame) with what `createImageBitmap` takes (`src/images.rs`), in its order: the EXIF orientation (unless `imageOrientation: 'none'`), the source rectangle (`x`, `y`, `width`, `height`, in the oriented image's pixels; past its edges it is transparent), the resize (`resizeWidth`, `resizeHeight`, one alone keeping the proportions, rounded up; `resizeQuality` `pixelated` nearest, `low` bilinear, `medium` Catmull-Rom, `high` Lanczos 3, with `fast_image_resize`'s SIMD), then `flipY`. Colour is multiplied by alpha before it is resampled, so a transparent pixel's colour does not bleed into its neighbours, and divided back out unless `premultiply`. It returns an id: `cancelDecode(id)` means `done` is never called and the pixels are freed as soon as the worker sees it (before it starts, between its steps, or as the image reaches the JavaScript thread); a decode cancelled before it starts wakes nothing. With `pixels: { width, height, premultiplied }` the source is a decoded image instead of bytes (what `createImageBitmap` of an `ImageBitmap` takes: the renderer resizes an image it had to decode at its own size). The worker shares its pixels rather than the JavaScript thread copying them, so a `close()` meanwhile frees them once the worker has its copy; they are cropped, resized and flipped the same way, their alpha changed only when `premultiply` differs. An error has a `reason`: `decode` (no image it knows, or a broken one) or `unsupported` (a format it knows and does not decode, such as AVIF, or more than 2^28 pixels).
- `__solid.a11y`: the scene's semantics for assistive technology (see "Accessibility").
- `__solid.notifications`: the desktop's notification service on the session bus (`org.freedesktop.Notifications`): `available()` asks the bus whether anything provides it, which the host does once as it starts so that `notifications` is absent where nothing does; `show` makes the call on a worker thread. Titles and bodies only: what the user does with a notification is not reported, because nothing listens on the bus. The `notifications` cargo feature, on by default, Linux only; 0.3 MB beside accessibility, whose D-Bus client it shares.
- `__solid.network`: NetworkManager on the system bus: `available()` (is it running: asked once as the host starts, so that `connectivity` is absent where it is not), `state()` and `watch(callback)`. `watch` starts one thread that sleeps on the bus until NetworkManager's `StateChanged` signal; nothing asks again. Online means NetworkManager's "connected, internet reachable" (state 70). The `connectivity` cargo feature, on by default, Linux only; 0.2 MB.
- `__solid.secrets`: the freedesktop Secret Service on the session bus (`org.freedesktop.secrets`), behind `secureStorage`: `available()` asks the bus whether anything provides it, once as the host starts, so that `secureStorage` is absent where the service is not. `get`, `set` and `remove` run on a worker thread; a plain session is opened on the first use and reused. Items carry `service=solid-platform`, `app=<namespace>` and `account=<key>`, so one app's keys cannot collide with another's. A value is passed to and from the keyring and never written to a file or logged here. A locked collection, or anything the service wants confirmed at a prompt, is an error: no keyring prompt is shown. The `secure-storage` cargo feature, on by default, Linux only; it shares the D-Bus client with accessibility.
- `__solid.appDir`, `args`, `exit` and `stats` (the loop's counters, for tests, with the display's `periodMs` and whether the swap is taken to wait for it, `vsync`). With `SOLID_DESKTOP_TEST` set, `__solid.test` puts made-up input and window events (minimized, hidden, occluded, shown, exposed, display changed, ...) on SDL's queue (`src/testing.rs`), and `cursor()` names the cursor shown; SDL's own window flags do not change.

`__solid` is the host module's interface, not an app's: apps use the platform's APIs, which `../src` implements over it (`desktopHost()`, the services, and the web-standard globals Hermes lacks).

## Input, scale and the screen saver

Input is event-driven: SDL's events are gathered while the loop drains them and reach JavaScript in one call per turn; a turn without events calls nothing. Sizes and pointer positions are in layout units, of which `scale` (the display's scale) make a pixel; the window asks for a high-density drawing buffer.

SDL turns the screen saver off for any program with a window. The runtime sets `SDL_HINT_VIDEO_ALLOW_SCREENSAVER` so that it stays allowed until an app asks otherwise (`keepAwake`).

Gamepads are not delivered. Nothing initialises SDL's joystick subsystem, and `SDL_HINT_AUTO_UPDATE_JOYSTICKS` and `SDL_HINT_AUTO_UPDATE_SENSORS` are set to 0 so that SDL never polls for them from its event wait (with a joystick open it would wake every few milliseconds).

## Accessibility

On Linux the runtime tells assistive technology (a screen reader, a switch device) what the scene means, through AccessKit's AT-SPI adapter over D-Bus. The host's semantics sink (`../src/semantics.ts`; `context.semantics` of `launchDesktop`) numbers the nodes an app registers and hands their fields to `__solid.a11y`: role, label, description, value, bounds, the checked, selected, expanded and disabled states, a heading's level, a range's minimum, maximum and value, and which of `focus` and `activate` the node has. The window is the root; a node hangs from the parent it was registered under.

- Nothing starts until an app registers a node: then the adapter's thread connects to the session bus and waits there for accessibility to be switched on. It does not poll, and with no session bus it ends.
- No tree is built until assistive technology is running. From then on a turn's changes go out as one update, in a microtask; a turn without changes sends nothing.
- What the technology asks of a node (focus it, do its default action) is delivered to the app's `focus()` and `activate()` on the JavaScript thread. A disabled node offers neither.
- The window's position, size and keyboard focus are passed on from the system's events. Under Wayland a window cannot know where it is, so screen coordinates are relative to it there.

A node's `bounds()` is read when it is registered or updated: a node that moves without either (a scroll, an animation) keeps its old place until its owner updates it. Windows and macOS have no adapter yet, and `context.semantics` is absent there, as it is in a run without a window.

It is the `accessibility` cargo feature, on by default; it adds 2.6 MB, most of it the D-Bus client. `tests/a11y/run.mjs` in the package above is its test: it plays the assistive technology on a session bus of its own, reads the tree from the accessibility bus and asks for actions.

## Idle

Nothing in the runtime polls. The loop waits in `SDL_WaitEvent`, with a timeout only while a timer or a paced frame is due; worker threads wait on their queue; a finished job wakes the loop with an SDL event. A run without a window uses no SDL at all and waits on a condition variable, because SDL's wait polls every millisecond when it has no window to wait on.

One wake remains that is not the runtime's: an SDL built with D-Bus support, as distributions build it, returns from its wait every three seconds to pump D-Bus (`DBUS_POLL_INTERVAL_NS` in `SDL_events_get_polling_interval`, SDL 3.4's `SDL_events.c`), whether or not there is a bus. It runs no JavaScript and does not reach the loop's counters, but the process does wake. It goes away with an SDL built without D-Bus, or when SDL waits on the D-Bus socket instead. Measured from outside on the settled gallery under Xvfb (`voluntary_ctxt_switches` of every thread in `/proc/<pid>/task`, 10 s): the main thread 4 times, 3.0 s apart, with a session bus and without one; the other 47 threads not at all.

## Frame pacing

A frame runs only when JavaScript asked for one (`requestAnimationFrame`), at most once per display refresh and only while the window can be seen (`src/pacing.rs`, unit-tested on a simulated clock):

- A frame that reached the screen is paced by the buffer swap when the swap waits for the display. Every other frame (it drew nothing, the swap does not wait, no window) is paced by the clock on an ideal timeline: due a whole period after the previous one was due, so the loop's own latency does not add up (a period after the previous start, with waits rounded up to whole milliseconds, ran 57 frames a second at 60 Hz). A frame more than a period late starts the timeline again rather than catching up in a burst. Waits are SDL's whole milliseconds; a frame may start half a millisecond early, which makes its time round to the nearest millisecond, and a timer is never early.
- Whether the swap waits starts as what the swap interval reports and is watched: four presented frames in a row under half a period apart hand pacing to the clock (a software rasterizer, sync forced off). That is decided afresh, and the display's period read again, when the window moves to another display or the mode of its display changes (`SDL_EVENT_WINDOW_DISPLAY_CHANGED`, `SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED`), and when the window comes back into sight. Not on every expose of a window that never left: X11 and Windows send one for every repaint and SDL one for every size change, and each would let a swap that does not wait run four frames back to back.
- While the window is minimized, hidden or occluded (as its events say, with SDL's own rules: shown also ends minimized; SDL's flags are read once, at start) requested frames are held, not run and not waited for, so the loop sleeps; they run when the window is back. Timers go on. Nothing is throttled to a slower rate: there is no timer for it.

## Layout

- `src/glue.cpp`: creates the Hermes VM, runs source or bytecode, compiles, drains promise jobs.
- `src/napi.rs`: the Node-API functions the host uses.
- `src/runtime.rs`: the event loop, timers and animation frames. `src/pacing.rs`: when a frame may run. `src/stats.rs`: `SOLID_DESKTOP_STATS`.
- `src/input.rs`, `src/keys.rs`, `src/window.rs`: input, key names, the window and clipboard.
- `src/system.rs`, `src/storage.rs`, `src/dialog.rs`, `src/http.rs`, `src/http_cache.rs`, `src/prefs.rs`: what the services are made of.
- `src/a11y.rs`: the scene's semantics for assistive technology.
- `src/notify.rs`, `src/network.rs`, `src/secrets.rs`: notifications; connectivity; secure storage.
- `src/testing.rs`: made-up input for tests.
- `src/worker.rs`: the thread pools for work that must not run on the JavaScript thread (decodes and resizes, on every core but one and at most four; files and the HTTP cache's writes; six for requests, of which asset loads take at most four and only when no other request waits). Every thread blocks until it has work and runs at a lower priority than the JavaScript thread; work nobody waits for (a cache write, a cancelled decode) does not wake the event loop when it ends.
- `src/gl/`: the GL context and binding. `table.rs` is the binding as one table, `bind.rs` the macro that generates code from it, `calls.rs` the calls that need more than argument conversion.
- `src/images.rs`, `src/files.rs`: image decoding, orientation and resampling; file reading.
- `src/console.rs`, `src/prelude.js`: output, `console`, and the report of unhandled rejections.
- `tests/`: scripts the runtime runs to test itself. The tests of a real scene are in the package above (`../tests`).

## Not done yet

`Intl.DisplayNames` and compact and significant-digit notation, gamepads, the macOS reduced-motion setting, unlocking a locked keyring or answering its prompts, notifications' actions, notifications, connectivity and secure storage on Windows and macOS (and connectivity on a Linux without NetworkManager), tray and menus, accessibility on Windows and macOS, losing and recreating the GL context (`renderer.destroy()` leaves its GL objects until the process exits), an AppImage, a Windows GUI subsystem build without the console window, opening a window on macOS without an EGL/ANGLE implementation, handing a link to an instance that is already running. Images: AVIF (its decoder is C and assembly to build on three systems), SVG, a GIF's later frames, colour profiles (pixels are taken as sRGB), and a JPEG decoded at a fraction of its size (the decoder has no DCT scaling: a resize decodes it whole first). HTTPS trusts Mozilla's compiled-in roots. Response bodies are buffered whole. Aborting a request does not close a socket a thread is blocked in. The HTTP cache keeps one variant per URL (`Vary`), does not merge concurrent requests for one URL, and has no stale-while-revalidate.
