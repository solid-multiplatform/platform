# Desktop

Target name: `desktop`. The feature matrix splits it into `desktop-linux`, `desktop-windows` and `desktop-macos`.

## Status: tested on Linux; preview on Windows and macOS

The desktop target runs a Solid Multiplatform component app in a native runtime written in Rust that embeds Hermes and draws the scene with WebGL through SDL3. **No Node.js runs the app.** Node is a build tool: it bundles the entry and, by calling the runtime, compiles Hermes bytecode. The executable that opens the window contains the JavaScript engine and the scene renderer; the app's code is the bytecode. The generated entry is `startApp(desktopHost(), App, options)`, and the host supplies router history.

Linux is the only system verified end to end, with a window and the real scene. macOS arm64 and Windows x64 (MSVC) build and run the runtime's headless tests in CI (`.github/workflows/desktop-runtime.yml`, jobs `macos` and `windows`). No CI job opens a window on those systems, so drawing there is `preview`.

## Platforms

|                           | Linux x64                                              | macOS arm64                                            | Windows x64                                                           |
| ------------------------- | ------------------------------------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------- |
| Build                     | `cargo build --release --locked` (SDL from the system) | `--features static-sdl`: SDL built from source (Cocoa) | `--features static-sdl`: SDL built from source (Win32, WGL, D3D, EGL) |
| Window and scene          | tested in the host suite                               | needs an OpenGL ES driver (below)                      | needs an OpenGL ES driver (below)                                     |
| Headless (`--headless`)   | tested                                                 | tested in CI                                           | tested in CI                                                          |
| Accessibility (AccessKit) | AT-SPI over D-Bus                                      | not implemented (`__solid.a11y` absent)                | not implemented (`__solid.a11y` absent)                               |
| Notifications             | D-Bus `org.freedesktop.Notifications`                  | not implemented (service absent)                       | not implemented (service absent)                                      |
| Connectivity              | NetworkManager over D-Bus                              | not implemented (service absent)                       | not implemented (service absent)                                      |
| `system.info().osVersion` | distribution and kernel                                | `SystemVersion.plist`                                  | absent (no Windows version API is linked)                             |

The scene's GL surface is OpenGL ES 3. On macOS, supply ANGLE's `libEGL.dylib`
and `libGLESv2.dylib` using `SDL_EGL_LIBRARY` and `SDL_OPENGL_LIBRARY`.
Windows can use a native WGL ES profile. To select ANGLE on Windows, put its
DLLs on `PATH`, set `SDL_OPENGL_ES_DRIVER=1` and point `SDL_EGL_LIBRARY` to
`libEGL.dll`. SDL first loads the system's OpenGL library for WGL.
The headless runtime requires no GL driver. [SDL OpenGL ES driver hint](https://wiki.libsdl.org/SDL3/SDL_HINT_OPENGL_ES_DRIVER)

macOS binaries are ad-hoc signed by the linker; no developer certificate is involved. Windows builds use the console subsystem, so a packaged app shows a console window when started; this is not hidden yet.

## Add it to an app

```sh
solid-platform init my-app --targets desktop
cd my-app
solid-platform add desktop <solid-multiplatform-host-desktop-<version>.tgz>
corepack pnpm install
corepack pnpm build desktop
corepack pnpm platform run desktop
```

`add desktop` installs `@solid-multiplatform/host-desktop` from a release archive (a local `.tgz` or an `https://` URL) and writes a `file:` dependency into `package.json`, as `add video` does.

With no archive it fetches only the runtime: `solid-platform add desktop none` downloads `solid-desktop-<platform>-<arch>.tar.gz` from the latest GitHub release and puts `solid-desktop` (or `solid-desktop.exe` on Windows) at `node_modules/@solid-multiplatform/host-desktop/prebuilt/<platform>-<arch>/`, where the host's CLI looks for it. `SOLID_DESKTOP_RUNTIME` takes precedence over everything and is used as given.

The `<platform>-<arch>` is Node's name for the system, which is also the release asset's: `linux-x64`, `darwin-arm64`, `win32-x64`. The archive holds the executable at its root. It is a `.tar.gz` on every platform; Windows 10 (1803 and later) ships the `tar.exe` that `add desktop none` uses.

The build tool for the target is the desktop host's own CLI (`@solid-multiplatform/host-desktop/cli`). It bundles `src/app.tsx` through the Solid universal renderer and the WebGL backend, then compiles the result to `targets/desktop/work/bundle/app.hbc`.

## Commands

- `solid-platform build desktop` writes `targets/desktop/work/bundle/app.hbc` and copies the app's fonts beside it.
- `solid-platform run desktop` builds, then starts the app in the runtime.
- `solid-platform dev desktop` builds and opens the app.
- `solid-platform package desktop` archives a relocatable app for the build machine. Linux uses `bin/<name>`, `resources/` and a `.desktop` entry. Windows uses `bin/<name>.exe` and `resources/`. macOS uses a `.app` bundle with `Contents/MacOS/<name>`, `Contents/Resources` and `Info.plist`. Use ICNS for an optional macOS bundle icon.
- `solid-platform plugins run desktop` bundles the plugin fixture and runs it **headless** in the runtime; it opens no window.
- `solid-platform add desktop …` installs the host and its runtime (above).

The runtime binary resolves as: `SOLID_DESKTOP_RUNTIME`, then the host package's `prebuilt/<platform>-<arch>/solid-desktop[.exe]`, then a source build when `HERMES_SRC`, `HERMES_BUILD` and `cargo` are available. That fallback adds `--features static-sdl` on macOS and Windows, so SDL is compiled from the crate's bundled source; a manual `cargo build` there needs the same feature or an SDL3 installation the `sdl3-sys` crate can find.

Screen variants ending in `.linux`, `.windows`, `.macos` or `.desktop` are selected by the OS the build runs on.

## Window chrome

The window's title bar is chosen once, at startup, and cannot change while the app runs (the runtime creates the window before the app's code runs, so it cannot be a `desktopHost()` option):

```json
{
  "desktop": { "titleBar": "custom" }
}
```

- `native` (the default) keeps the window system's decorations. The scene renders no controls and no drag regions.
- `custom` creates a borderless window whose scene draws its own chrome: `<TitleBar>` (with platform minimize/maximize/close), `<WindowDragRegion>` and `<WindowNoDrag>` from `@solid-multiplatform/platform/primitives`.
- `hidden` creates the same borderless window without any automatic chrome; an app that mounts its own `<TitleBar>` gets drag regions and insets all the same.

An explicit flag wins over the packaged setting: `solid-desktop --title-bar=native|custom|hidden app.hbc`, which is what `solid-platform run desktop --title-bar=…` passes; packaging writes the same setting to `resources/app.json`, which the runtime reads before SDL starts; `--diagnostics` prints the mode the next run would ask for, the video driver, and that a running app reports the hit test. In the app, `useHost().chrome` is the `WindowChrome` the design defines (`mode`, `hitTestInstalled`, event-driven `state()`, `minimize`, `toggleMaximized`, `setFullscreen`, `requestClose`, `showSystemMenu`); a mounted `<TitleBar>` publishes its height as `insets.systemBars.top` and `insets.safeArea.top`, so `<Screen>` content moves below it. Render the bar beside `<Screen>`, not inside it, or the inset is counted twice.

How dragging works: the primitives measure their laid-out rectangles and publish them in one batch per layout turn; the runtime converts them to window coordinates with the inverse of the window's scale factor, keeps them in an immutable snapshot, and the SDL hit-test callback only reads that snapshot (no JavaScript, no allocation, no polling). Resize edges (~7 scene units, larger corners) win over the bar's drag rectangle; the deepest region wins after that, with interactive nodes (buttons, fields, links — anything with `onEnter` or `onMouseClick`) claiming their press over a drag region that encloses them. If the borderless window or its hit test is refused before the first frame, the runtime recreates a native window and reports `native`; it never leaves a borderless window without the scene's chrome.

What stays preview or later:

- **Windows**: the hit test maps to `HTCAPTION`/`HT*`, so move, resize, snap and the title-bar double-click stay OS-owned; a snap-layout flyout on a custom maximize button is not provided. DWM snap, multi-monitor DPI and RDP remain unverified.
- **macOS**: SDL on Cocoa ignores the `RESIZE_*` hit-test results and a borderless window has no traffic lights; real macOS chrome waits for an AppKit phase (`handoff/title-bar-design.md`).
- **Wayland**: `xdg-decoration` lets the compositor decorate a borderless window, so double chrome is possible; the runtime keeps the scene bar and reports the requested mode.
- Tiling window managers may ignore maximize; the controls follow events, never a local guess. Double-click on a drag area to maximize works only where the OS owns it (Windows); elsewhere it is not implemented, and the framework reports nothing it does not do.

## Window size, cursor, motion, closing and Back

The window opens at 1280 x 720 layout units at any display scale: 1920 x 1080 pixels at 150 %, 2560 x 1440 at 200 %. The runtime creates it hidden, converts the size to window coordinates (pixels on X11 and Windows, points on Wayland and macOS), and shrinks it with its proportions kept to fit the display's usable area. It then centres and shows the window before the app's script runs. An app sets its own initial size and minimum, in layout units:

```json
{
  "desktop": {
    "window": {
      "width": 1000,
      "height": 600,
      "minWidth": 640,
      "minHeight": 400
    }
  }
}
```

`solid-platform run desktop` passes these as `--window-size=1000x600` and `--min-window-size=640x400`, and `package desktop` writes them into `resources/app.json` beside `titleBar`. The runtime reads that file before SDL starts, and a flag wins over it. A side that is not given is 1280 or 720 for the size and 0 (no minimum) for the minimum. The minimum is applied again when the display's scale changes, and it never exceeds the usable area. `useHost().surface.setMinimumSize(width, height)` changes it while the app runs.

- **Cursor**: a node's `cursorStyle` sets the system cursor under the pointer. `grab` and `grabbing` show the move cursor, `zoom-in` and `zoom-out` the default one, and `none` hides it. The runtime calls SDL only when the shape changes.
- **Reduced motion**: the window's `preferences` service reports the system's setting, so `wantsReducedMotion()` follows it ([Accessibility settings and speech](/services.md#accessibility-settings-and-speech)); the deprecated `viewport().reducedMotion` still carries it. On Linux it comes from the desktop portal (`org.freedesktop.appearance reduced-motion`, GNOME's `enable-animations`, KDE's `AnimationDurationFactor`) and is read on a worker thread. On Windows it comes from `SPI_GETCLIENTAREAANIMATION`. The runtime asks as it opens the window, on a thread of its own, so the app's first frame already has the answer (it waits for it at most 200 ms after asking; a portal slower than that is followed when it answers). The host asks again when the window gains focus or the system theme changes; nothing polls. Without a portal it is `false`. macOS is not read yet and stays `false`.
- **Closing**: `useHost().chrome.onCloseRequest(listener)` lets an app keep the window when the user closes it: if any listener returns `false`, the window stays. A quit (the system's quit, `SIGTERM`, the end of the session) cannot be refused. It disposes of the app and ends the process.
- **Back**: the host supplies an in-memory router history and a Back dispatcher. The mouse's back button (X1), Alt+Left on Linux and Windows, Cmd+[ on macOS and the keyboard's BrowserBack key go Back through the focus path, as a TV remote's Back does. A key that something handled goes no further. Escape is left to the app (it closes modals). Dropped files are not bound here yet.

## Internationalization

Hermes on Linux has no `Intl`. The runtime supplies it from ICU4X (`packages/host-desktop/native/src/intl.rs`), with the data compiled into the executable, and a thin spec-shaped layer (`packages/host-desktop/src/web/intl.ts`) installs it beside the other web globals. It is defined only when the engine has none, builds no formatter until an app asks for one, and caches instances by their serialized locale and options.

- `Intl.PluralRules`: `select`, `resolvedOptions`.
- `Intl.NumberFormat`: decimal, currency, percent and unit styles, grouping, fraction digits, `formatToParts`.
- `Intl.DateTimeFormat`: date and time styles or individual fields, `formatToParts`, and time zones from the system's IANA database (`TZ` is applied for the call and restored).
- `Intl.RelativeTimeFormat`, `Intl.ListFormat`: `format`, `formatToParts`, `resolvedOptions`.
- `Intl.Collator`: sorting only (`compare`), no options.
- `Intl.getCanonicalLocales`; invalid language tags throw `RangeError`.

`encodings` and `numberingSystem` are the locale's defaults; compact notation, significant digits, non-default hour cycles and `Intl.DisplayNames` are not implemented (the SDK already treats display names as optional). `style: "unit"` appends a short unit symbol from a small table. Every CLDR locale is compiled in, so no data file ships and adding a locale is not a build step. The formatters cost about 2 MB of the executable.

## Network requests and the HTTP cache

`fetch`, the `request` service and the images and files an app loads over http(s) share the runtime's HTTP client: six request threads, which a server that stops answering cannot hold for long. Connecting may take 30 s, the response's headers 120 s, any one read or write 60 s and the whole body, sent or received, 5 minutes; then the request fails with a `TypeError` and its thread is free. An aborted request that is still waiting for a thread never connects.

Images, fonts and other assets the renderer loads wait behind the app's own requests and use at most four of the six threads, so a wall of posters never queues an API call; one exchange of theirs may take 30 s, body included, before it fails with the reason `timeout`. Their failures carry the reasons of the renderer's image contract (`http` with the status, a missing file as a 404, `network`, `timeout`, `decode`, `unsupported`), and when the renderer cancels a load it stops the request (a queued one never connects) and, once the bytes are in, the decode. An image's request sends `Accept: image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8`, so a server that picks a format never sends AVIF.

## Images

PNG, JPEG, WebP and GIF (its first frame) decode on the runtime's decode threads, never on the JavaScript thread, through the renderer's `createImageBitmap` with its options as a browser takes them: a source rectangle, `resizeWidth`/`resizeHeight` (one alone keeps the proportions) with `resizeQuality` (nearest, bilinear, Catmull-Rom or Lanczos 3, SIMD), `imageOrientation` (`from-image`, the default, applies the EXIF orientation; `none` keeps the stored pixels, which is what the renderer asks for; `flipY`), and `premultiplyAlpha`. Its source is a Blob or an image it decoded (which the renderer resizes when it had to decode an image at its own size; that image keeps its alpha unless `premultiplyAlpha` says otherwise). Resampling multiplies colour by alpha first, so edges against transparency do not darken. A decode asked for at display size therefore never holds the full-size pixels past its own decode thread. The renderer asks for the size an image is drawn at (`capabilities.images.decodeToSize` is true here): a 1000 x 1500 poster in a 200 x 300 box is a 210 x 315 texture, decoded again only when its box outgrows it. AVIF, SVG, a GIF's later frames and colour profiles are not decoded. Details: `packages/host-desktop/native/README.md`.

They also share an HTTP cache (RFC 9111) in memory and on disk, as a browser's: a poster shown again, or an answer asked for again, comes from it while it is fresh, and costs a conditional request (a 304, no body) when it is stale and has an `ETag` or `Last-Modified`. It follows `Cache-Control` (`max-age`, `no-cache`, `no-store`, `public`), `Expires`, `Vary` and, without those, a tenth of the time since `Last-Modified` (at most a day); a response to a request with `Authorization` is kept only when it is `public`. `fetch`'s cache modes work as in a browser: `default`, `no-store`, `reload`, `no-cache`, `force-cache` and `only-if-cached` (a miss is a network error, and so is any method but GET or an app without the cache: nothing is sent). Redirects go through it one by one, so a permanent redirect is kept and what a redirect leads to is kept under its own URL. A POST, PUT or DELETE to a URL drops what was kept for it.

`desktopHost({ id, httpCache: { memoryBytes, diskBytes } })` sets its budgets (32 MB in memory and 256 MB on disk by default; `httpCache: false` turns it off). The disk tier is `http/` in the app's cache directory (`$XDG_CACHE_HOME/<id>`, `~/Library/Caches/<id>`, `%LOCALAPPDATA%\Cache\<id>`), so apps with different ids never share it; the least recently used files go when a write passes the budget. `clearHttpCache()` from `@solid-multiplatform/host-desktop` empties both tiers. Nothing of it runs while the app is idle: no timer, no sweep, and the directory is first read by the first write, on a file thread.

## Frame pacing and statistics

`requestAnimationFrame` runs at most once per display refresh. When the buffer swap waits for the display (vertical sync) it paces drawn frames; otherwise the runtime paces them by the clock on an ideal timeline, so a 60 Hz display gets 60 frames a second, not 57. A swap that evidently does not wait (a software rasterizer, sync forced off) hands pacing to the clock; that is decided again, and the display's refresh rate read again, when the window moves to another display or comes back into sight. While the window is minimized, hidden or occluded no frame runs and nothing is presented: requested frames wait until the window is back, as browsers suspend animation frames of a hidden document. Timers keep running. Details: `packages/host-desktop/native/README.md` ("Frame pacing").

`solid-desktop --version` prints the version and the commit the runtime was built from. With `SOLID_DESKTOP_STATS=1` the runtime prints one `SOLID_STATS {json}` line with frames, presents, loop wakeups, missed frames, the display period and frame interval and frame work percentiles on `SIGUSR1` and at exit, for tools outside the process; without the variable nothing is recorded and no thread runs.

On Wayland SDL picks the Wayland driver before X11. CI runs the scene, host and pacing suites on a headless Weston as well as on Xvfb; nothing has been checked on a desktop compositor (fractional scaling, server-side decorations, text-input-v3 input methods).

## How it is tested

- `packages/host-desktop/native/tests/run.sh` runs the runtime's headless tests and two windowed tests. macOS and Windows CI runs the windowed cases separately with the ANGLE libraries from the workspace's pinned Playwright Chromium. The tests check pixels, OpenGL bindings and idle scheduling.
- `packages/host-desktop/tests/run.sh` is the full host suite on Linux: Rust tests, the platform adapter, the web-standard globals, the real scene against Chromium, an app through the host (input, text fields, services, idle, closing), images through the renderer (`tests/images`: decoded and uploaded at the size they are drawn at, again when the box grows, an EXIF-tagged JPEG resized in a second step, a broken, an empty and a missing image failing with their reasons), requests and the HTTP cache (`tests/network`: six stalled bodies time out at the test's limits while a seventh request completes and an aborted one never reaches the server; a read limit, a body limit and an upload the server stops reading; posters, `fetch`'s cache modes, 304 revalidation, `Vary`, redirects, credentials and invalidation counted at the server; a second process served from the disk; `clearHttpCache()`; 3 MB into a 1 MB disk budget keeping the newest; and a settled scene with a warm cache: no frame, no present, one wakeup, no worker thread awake), frame pacing and idle (`tests/perf`: 3 s of animation with a median frame interval within 0.5 ms of the display period and at least 175 frames; no frame, present or more than one wakeup while the window is minimized, hidden or occluded, and frames back within two periods; a settled scene idle for 2 s; the `SOLID_STATS` line on `SIGUSR1` and at exit; and 200 posters scrolled to the end and back while they load: each downloaded once, textures within the renderer's size for the box, at most 3 ms of JavaScript-thread CPU a frame, a peak under 350 MB, and a 95th percentile frame interval within 1.5 periods), the scene's window chrome (`tests/chrome`: a borderless window whose bar drags and whose edges resize under a real window manager, the fallbacks, the insets, and an idle run), a packaged app moved and run from its archive, accessibility over AT-SPI and the session services, and the window (`tests/window`, on X servers of its own: 1280 x 720 layout units at 100, 150 and 200 % and fitted to a screen too small for it; the size and minimum from `app.json` and from the flags; `setSize` stopped at the minimum, also after the display's scale changed; a huge size fitted with its proportions and bad sizes refused; the cursor over a text node, a button and empty space, with no cursor call in a settled scene; the mouse's back button and Alt+Left going Back while Escape and Left do not, a held Alt+Left going Back once, and Back at the root doing nothing; a close refused from the test event and from a real `WM_DELETE_WINDOW`, then accepted; quit not refusable; reduced motion from a stand-in portal for GNOME, KDE, the appearance key and a version 1 portal in the app's first frame, followed when a slow portal answers late, read again on focus, and false without a portal or a bus).
- `packages/platform/tests/cli/desktop-smoke.sh` packs the platform and the host, generates an app, installs the host, builds bytecode, and runs it under `xvfb-run` with the runtime's `--first-frame-exit`: the runtime prints `first frame presented` and ends, so no window is left open. It skips with one line when `xvfb-run` or a built runtime is absent.
- `packages/platform/tests/cli/projects-smoke.sh` runs the desktop plugin and builds the desktop target of the generated app when a runtime is available (no window).
- `.github/workflows/desktop-runtime.yml` builds Hermes, the runtime and the static-SDL release archives on Linux, macOS arm64 and Windows x64. Linux runs on every pull request: the full host suite on a virtual display (with the memory, pacing and idle gates), `desktop-smoke.sh`, `projects-smoke.sh` with the runtime, and the gallery's first frame. The `linux-wayland` job then runs the runtime's own tests and the scene, host and pacing suites with the released runtime on a headless Weston (`SOLID_DESKTOP_VIDEO_DRIVER=wayland`; input comes from the runtime's test events, since xdotool is X11's). macOS and Windows run the headless subset, on a pull request only when the runtime or the workflow changed. The tag-triggered `release` job attaches `solid-desktop-linux-x64.tar.gz`, `solid-desktop-darwin-arm64.tar.gz` and `solid-desktop-win32-x64.tar.gz` to the GitHub release.
- `packages/platform/tests/cli/unit/{add-desktop,desktop-target}.test.mjs` test runtime/asset resolution with a faked fetch and filesystem, and the desktop command dispatch.

On Linux the host suite covers the generated entry through `startApp(desktopHost())`: keys and focus (including real X events through xdotool), pointers and the wheel, text fields, the services (`settings`, `lifecycle`, `links`, `request`, `clipboard`, `share`/`haptics` only as absent, `deviceInfo`, `battery`, `memory`, `keepAwake`, `openExternal`, `locale`, `colorScheme`, `keyEvents`, `download`, `filePicker`, `fileSystem`), notifications and connectivity on a test bus, the idle rule, packaging, and the AccessKit tree over AT-SPI. `connectivity` and `notifications` need a stand-in on the test bus; `secureStorage` is not tested because the app must pass a keyring module.

What this does not cover:

- macOS and Windows open no window in CI; drawing, input and the package of an app on those systems are unverified.
- macOS x86_64 (Intel) is not built in CI; only arm64 is. The Rust and C++ are architecture-neutral, but no job proves the Intel build.
- Windows on a hosted runner has no GPU, so the WGL/EGL ES path is only checked by compilation there.
- `system.info().osVersion` is absent on Windows.
- The GitHub release download path in `add desktop none` is unit-tested through a fake fetch, not against the live GitHub API.
- No AppImage is produced.

The feature matrix marks the Linux cells `tested`; the Windows and macOS cells remain `preview`.
