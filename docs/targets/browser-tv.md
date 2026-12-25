# Browser TVs

Target names: `tizen` (Samsung), `webos` (LG), `vizio`.

These TVs run a browser engine, so they use the web backends and the web service providers with a TV-specific viewport and remote input. The phone's services (`haptics`, `orientation`, `systemBars`) are not installed and report `unavailable`. `keepAwake` is installed only where the engine has the Screen Wake Lock API or, on Tizen, where the app loads Samsung's `$WEBAPIS/webapis/webapis.js` (it then turns the TV's screen saver off); elsewhere it reports `unavailable` ([services](../services.md)).

## What it is built from

A build makes two choices, separately: the oldest engine the bundle must parse on (its syntax floor) and what draws the scene (its backend).

- Syntax floor: Chromium 85 by default, which Samsung and LG TVs have from 2022. `tizen.minVersion` or `webos.minVersion` in `solid-platform.config.json` lowers it to the engine of the oldest TV the app supports (the table below). Below Chromium 85 the build runs `@vitejs/plugin-legacy` with `chrome >= <floor>`: syntax transforms and the polyfills that engine lacks, and the framework's polyfill loader compiled for the same floor. At Chromium 85 and above esbuild targets the floor directly. Vizio builds at Chromium 85.
- Backend: WebGL by default, or Canvas 2D with `--backend canvas`. The generated entry starts the app on `tvHost(webHost, { target })` for WebGL and on `tvHost(canvasHost, { target })` for Canvas 2D; `canvasHost` comes from `@solid-multiplatform/platform/browser-tv/canvas`, and a Canvas 2D build also resolves the `canvas` package condition. WebGL draws text from the MSDF atlases in `assets/fonts`. Canvas 2D draws it with the font files there (`.ttf`, `.otf`, `.woff`, `.woff2`), which the build copies and the app loads before drawing text; the family is the file name up to its first hyphen (`Lato-Regular.ttf`: `Lato`), or the `family` of a `fonts` entry with a `file` in the config. `init` copies `Lato-Regular.ttf` and its licence there. Without a font file the build prints one warning and text is drawn in the TV's sans-serif.
- `--legacy`: Canvas 2D at the Chromium 38 floor, into `dist-legacy`. It is the build for webOS 3 TVs (2016 and 2017) and for engines without a usable WebGL. It cannot be combined with `--backend webgl`: for WebGL on an older TV, set `minVersion` instead.
- Host: the browser host with the TV's `target`. The capability defaults differ per TV: `tizen` and `vizio` declare a remote only; `webos` declares a remote and a pointer. Router history comes from the host over `window.history`.
- CLI target: `targets/<target>` holds the target's `package.json`, its install and `public/`. Every build writes its Vite project into `targets/<target>/work`: `vite.config.mjs` from the target, floor and backend, `index.html` and `main.ts`, and then runs `vite build --config work/vite.config.mjs`. A `vite.config.mjs`, `index.html` or `manifest.webmanifest` that an older `init` wrote in `targets/<target>` is not read, and the build prints one line naming it. The generated `work/main.ts` starts the app on `tvHost` from `@solid-multiplatform/platform/browser-tv/input` (`ps4Host` for the PS4), which fits the scene's 1920×1080 logical stage to the display, centred (`bindTVViewport`), and binds the remote (`bindBrowserTV`).

## The remote

`tvHost` gives the scene the remote's keys by their W3C `KeyboardEvent.key` names, the same names the Android TV and Roku hosts deliver, so a handler such as `onKeyPress` or a `keyMap` entry is written once for every TV:

- Engines before Chromium 51 (webOS 3, Tizen 3.0) send a key code and no `key`. The host names the arrows, Enter, Escape, Backspace and the digits from their codes when an event has no name, and names the vendor buttons whatever name they came with: Back (Tizen 10009, webOS 461) is `Backspace`, which the Back dispatcher takes on a remote; play 415, pause 19, stop 413, play/pause 10252, rewind 412, fast-forward 417, previous and next track 10232 and 10233 are `MediaPlay` to `MediaTrackNext`; the colour keys 403 to 406 are `ColorF0Red` to `ColorF3Blue`; channel up and down (Tizen 427 and 428) are `ChannelUp` and `ChannelDown`. The codes are Samsung's ([remote control](https://developer.samsung.com/smarttv/develop/guides/user-interaction/remote-control.html)) and LG's ([Magic Remote](https://webostv.developer.lge.com/develop/guides/magic-remote)).
- Tizen gives an app only the arrows, Enter and Back unless it registers a key. Every app registers the media keys (play, pause, play/pause, stop, fast-forward, rewind, next and previous track) where the TV lists them. `tizen.remoteKeys` in `solid-platform.config.json` adds colour keys, `ChannelUp`, `ChannelDown` and the digits `"0"` to `"9"`, for example `"tizen": { "remoteKeys": ["ColorF0Red", "ColorF1Green"] }`. A registered key is the app's, and the TV no longer acts on it: registered digits stop changing channel. The keys are registered once at launch and unregistered when the app stops. In code, `tvHost(webHost, { target: 'tizen', remoteKeys: [...] })`.
- webOS: LG's Magic Remote has a pointer mode and a 5-way mode. While its cursor shows, the node under the pointer takes the hover state and focus, as LG's own apps behave. An arrow key hides the cursor; webOS reports that as `cursorStateChange` ([system UI visibility](https://webostv.developer.lge.com/develop/guides/system-ui-visibility)), the hover goes and the keys move focus from the node the pointer left focused. The focus ring follows the `always` policy in both modes. Tizen and Vizio pointer remotes click; they do not hover.
- Exit: on Tizen the root Back closes the app (`tizen.application.getCurrentApplication().exit()`), on webOS it hands Back to the launcher (`webOS.platformBack()`). Vizio's exit is unavailable: it is a call into the SmartCast companion library, whose reference only registered Vizio partners can read. Third-party porting guides name `window.VIZIO.exitApplication()`, which this project could not confirm, and the generated page loads no vendor script that would define it.

Nothing of this runs while the remote is still: there is no polling and no timer, only the listeners for input.

## Build and package

```sh
corepack pnpm build tizen                       # WebGL at the floor of tizen.minVersion: targets/tizen/dist
corepack pnpm build webos --backend canvas      # Canvas 2D at the same floor: targets/webos/dist
corepack pnpm build tizen --legacy              # Canvas 2D at Chromium 38: targets/tizen/dist-legacy
corepack pnpm platform package tizen            # build, then config.xml and the .wgt
corepack pnpm platform package webos --legacy   # build, then appinfo.json and the .ipk
```

`build` makes the app directory only. `package` builds it, writes the vendor's manifest into it and runs the vendor's packaging tool:

- Tizen: `config.xml`. When `signing.tizen.profile` (or the environment variable `TIZEN_SECURITY_PROFILE`) names a signing profile, `tizen package -t wgt` makes the signed `.wgt` in the same directory. Without one you get the unsigned app directory.
- webOS: `appinfo.json`, then `ares-package --no-minify` (Vite has minified the bundle already). The `.ipk` lands in `dist-package` (or `dist-legacy-package`).
- Vizio: the output is the web assets in `dist`. There is no packaging step.

`dev` is not available for these targets; `run` is.

## Run on a TV

```sh
corepack pnpm platform devices tizen                # the TVs and emulators sdb is connected to
corepack pnpm platform run tizen --device <serial>  # package, install with Tizen Studio's CLI, launch
corepack pnpm platform logs webos                   # the app's console, until Ctrl-C
corepack pnpm platform screenshot webos shot.png    # a PNG of the app's page
corepack pnpm platform run vizio --host             # serve the build to the network
```

With one device connected (Tizen) or one TV set up (webOS), `--device` is not needed. `run` takes `--legacy` and `--backend` as `build` does, and `--no-build` installs the last package.

- Samsung (Tizen): install Tizen Studio with Samsung's TV extension, then put its `tools` and `tools/ide/bin` directories on `PATH` or set `TIZEN_STUDIO_HOME` to the Tizen Studio directory. Turn on developer mode on the TV with this computer's address, connect it with `sdb connect <tv-address>`, and make a Samsung certificate profile for it in Tizen Studio's Certificate Manager; name the profile in `signing.tizen.profile`. `run tizen` stops before anything else when no profile is set. It packages the signed `.wgt`, then runs `tizen install -n <file>.wgt -s <serial> -- <dir>` and `tizen run -p <application id> -s <serial>` ([Samsung's CLI](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/command-line-interface.html): `-s` is the serial `sdb devices` prints, `-p` the application id in `config.xml`). A failure the Tizen CLI prints stops the command even when the CLI exits with 0.
- LG (webOS): turn on Dev Mode with LG's Developer Mode app and add the TV once with LG's CLI, which the first build installs in `targets/webos` (`corepack pnpm --dir targets/webos exec ares-setup-device`, then `ares-novacom --device <name> --getkey`; [LG's guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app)). `devices webos` lists what `ares-setup-device` knows; the `emulator` entry, which LG's CLI always lists, is used only when `--device emulator` names it. With several TVs, the one marked default (`ares-setup-device --default <name>`) is used. `run webos` packages the `.ipk`, then runs `ares-install -d <device> <ipk>` and `ares-launch -d <device> <id>`. The CLI runs LG's scripts with Node itself, so no `.cmd` wrapper is involved on Windows.
- Vizio and PS4: `run` serves the build on localhost; `--host` serves it on every network of this computer and prints a URL per address for the TV or the PS4 to open. Neither has a device tool the CLI drives, so they have no `devices`, `logs` or `screenshot`.

`logs` and `screenshot` read the app through the TV's web inspector, the Chrome DevTools protocol both vendors give a developer-mode app; LG's own `ares-log` and `ares-device --capture-screen` are for webOS OSE and Auto, not webOS TV (their help in LG's CLI lists them for those profiles only). On webOS, `ares-inspect -d <device> -a <id>` launches the app if it is not running and tunnels its inspector to this computer while the command runs. On Tizen, `sdb shell 0 debug <application id>` launches the app in debug mode and prints its inspector port, as Samsung's Web Inspector tool (Wits) reads it; the CLI reaches a TV connected over the network at the TV's own address and the emulator through `sdb forward`, which it removes afterwards. A Tizen `logs` or `screenshot` therefore shows a fresh launch of the app. `logs` prints each console call with its level, the page's uncaught errors and, on engines from Chromium 55, the engine's own messages such as a failed image load; older engines (Tizen 3.0, webOS 3 and 4) report the console only. It stops on Ctrl-C, after `--timeout <seconds>`, or when the app closes.

On Windows, Tizen Studio's `tizen` is a `.bat` file: the CLI runs it through `cmd.exe` with each argument quoted, so a path with a space or a `%` reaches it intact.

### What the manifests declare

The manifests come from `solid-platform.config.json`:

| Setting                                                                               | Tizen `config.xml`                                                                                                       | webOS `appinfo.json`    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------- |
| `id`                                                                                  | the widget id `http://<id>/`, and the package id: ten letters and digits derived from `id`                               | `id`                    |
| `name`                                                                                | the application id `<package id>.<name without hyphens>`                                                                 |                         |
| `displayName` (default `name`)                                                        | `<name>`                                                                                                                 | `title`                 |
| `version` (a prerelease suffix is dropped)                                            | `version`, at most `255.255.65535`                                                                                       | `version`               |
| `icons` (the `tizen` or `webos` entry, else `default`, else the largest `NxN`; a PNG) | `icon.png` in the build                                                                                                  | `icon.png` in the build |
| `tizen.packageId`                                                                     | replaces the derived package id                                                                                          |                         |
| `tizen.access` (default `["*"]`)                                                      | one `<access>` per origin: `*`, `https://api.example.com`, or `https://*.example.com` for the host and its subdomains    |                         |
| `tizen.privileges`                                                                    | added to `http://tizen.org/privilege/internet` and `http://tizen.org/privilege/tv.inputdevice`, which every app declares |                         |
| `webos.vendor` (default `Application developer`)                                      |                                                                                                                          | `vendor`                |

Every webOS app also gets `disableBackHistoryAPI: true`, so Back reaches the app as key 461 and the framework decides what it does (an open modal's `onBack`, then the screen history, then exit), and `resolution: "1920x1080"`, the stage size. A Tizen app without the internet privilege and an `<access>` origin loads nothing from the network. When `webos` is a target, `id` may hold only lowercase letters, digits, `-` and `.`, and must not be under LG's reserved `com.palm`, `com.palmdts`, `com.webos` or `com.lge` ([LG appinfo.json](https://webostv.developer.lge.com/develop/references/appinfo-json)); the config check fails otherwise.

The package id used to be derived from the app name. It now comes from `id`, so renaming the app keeps it, but a TV treats a package built before this change as a different app: uninstall the old one, or set `tizen.packageId` to the id it had (the `package` attribute in its `config.xml`).

### Which TVs a build runs on

Each build parses on a minimum Chromium: the first column is the setting, or the target alone when the config sets none. Tizen's `required_version` is the oldest Tizen whose web engine has it. `package` prints both. The floor is the same for either backend, except `--legacy`.

| Build                     | TVs              | Chromium floor | Tizen `required_version` |
| ------------------------- | ---------------- | -------------- | ------------------------ |
| `tizen.minVersion: "3.0"` | Samsung 2017     | 47             | 3.0                      |
| `tizen.minVersion: "4.0"` | Samsung 2018     | 56             | 4.0                      |
| `tizen.minVersion: "5.0"` | Samsung 2019     | 63             | 5.0                      |
| `tizen.minVersion: "5.5"` | Samsung 2020     | 69             | 5.5                      |
| `tizen.minVersion: "6.0"` | Samsung 2021     | 76             | 6.0                      |
| `tizen`, or `"6.5"`       | Samsung 2022     | 85             | 6.5                      |
| `webos.minVersion: "3"`   | LG 2016 and 2017 | 38             |                          |
| `webos.minVersion: "4"`   | LG 2018 and 2019 | 53             |                          |
| `webos.minVersion: "5"`   | LG 2020          | 68             |                          |
| `webos.minVersion: "6"`   | LG 2021          | 79             |                          |
| `webos`                   | LG 2022          | 85             |                          |
| `webos.minVersion: "22"`  | LG 2022          | 87             |                          |
| `--legacy`                | every TV above   | 38             | 3.0                      |

For example, an app for 2018 Samsung TVs sets `"tizen": { "minVersion": "4.0" }`. The table is `engines` in `cli/vite-config.mjs`. Tizen 2.3 and 2.4 (2015 and 2016 TVs) run a WebKit engine and are not supported by any build. `appinfo.json` has no minimum-version field. A WebGL build at an older floor parses on those TVs, but whether their GPUs draw it at frame rate is unmeasured: no TV of those years has run it in this project, so it is preview.

## How it is tested

- `projects` job: `tests/cli/projects-smoke.sh` builds `tizen` (at the default floor and with `minVersion` `"4.0"`), `tizen --legacy`, `webos` (default, and WebGL at `minVersion` `"3"`), `vizio` and `vizio --backend canvas` from a generated app and drives each build in desktop Chromium with `tests/cli/browser-smoke.mjs --tv`. That script checks the stage scaling at several display sizes and pixel ratios, a plugin command through keyboard input, and pointer clicks through four viewport sizes. It then runs `package tizen` and `package webos`: `tests/cli/tv-manifest-check.mjs` checks the written `config.xml` and the `appinfo.json` inside each extracted `.ipk` (id grammars, privileges, access origins, `required_version`, the required webOS keys and `disableBackHistoryAPI`, and that the files they name exist), and the modern `.ipk`'s app directory is driven in Chromium like the build. No Tizen signing profile exists in CI, so `tizen package` itself does not run.
- `browser` job: the WebGL and Canvas backends themselves, in Chromium, Firefox and WebKit (see [Web](/targets/web.md)). `tests/webgl/tv-host.test.tsx` starts a scene on `tvHost(webHost, { target })` as the generated entry does and sends remote keys with a key code and no `key`: Tizen's Back closes an open modal, the arrows move focus, and the media, colour and digit keys reach the focused node by name. It registers keys on a simulated `tizen.tvinputdevice` (the media keys by default, `remoteKeys` on request, a key the TV does not list or refuses left out, all released on stop), drives the Magic Remote's pointer and `cursorStateChange` on webOS, and checks that a settled scene schedules nothing. The Vitest config's projects `chromium`, `firefox` and `webkit` run the same `tests/webgl` suite in each engine; Chromium alone is launched on SwiftShader because its headless build has no GPU; Firefox runs under `xvfb-run`, since it creates no WebGL context without an X display.
- `showcase (chromium|firefox|webkit)` job: a matrix that builds the showcase once per engine and runs `apps/showcase/tests/showcase.e2e.mjs dist/web web <engine>` in each. It walks the app with a real keyboard and mouse, checks the ARIA mirror at every step, probes every installed service, and requires the two-second idle rule on home and each of the twelve screens. The engine differences the walk records are browser policy, not the framework: Chromium grants the clipboard through the test context, while unattended Firefox and WebKit refuse a clipboard write and a wake lock.
- Device procedure: `node apps/showcase/tests/showcase.e2e.mjs dist/tizen tizen <engine>` runs a browser-TV bundle's probe mode and the two-second idle check in a desktop engine. It is not part of CI for the TV targets. Run on 2026-11-19 against a Tizen bundle in Chromium, Firefox and WebKit: every probe and the idle check passed in all three, with only the engine-policy differences recorded above. This is a desktop browser running the TV bundle, not television evidence.

## Which engine stands for which screen

The TV vendors' runtimes are all Chromium-derived, so Tizen, webOS and Vizio stay on the Chromium runs. The other two engines are insurance against a Chromium-only API or behavior reaching the framework:

| Engine   | Backs                                                                                                                                  |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Chromium | Tizen, webOS and Vizio (their web engines are Chromium-based), plus desktop Chrome/Edge                                                |
| WebKit   | Safari on iPad and Mac; TV browsers embedding WebKit; it is the closest engine to the TVs' shared Chromium that is not Chromium itself |
| Firefox  | Firefox-based TV and set-top browsers, and a second independent implementation of the same web APIs                                    |

None of this is television hardware: it runs the same bundles in a desktop browser. WebKit is the engine most likely to expose a missing API, and Firefox the second.

What this does not cover:

- No test runs on Tizen, webOS or Vizio hardware, or in a vendor emulator. Remote key codes, the signed Tizen package, old-engine behaviour, the network access the Tizen manifest grants and Back with `disableBackHistoryAPI` on a real TV are unverified by this project. So are `run`, `devices`, `logs` and `screenshot` against a TV: `tests/cli/unit/browser-tv-devices.test.mjs` drives them with the output of the vendors' tools faked, and `tests/cli/tv-inspector-smoke.mjs` (in the `projects` job) runs the inspector client against the DevTools endpoint of current Chromium and of Chromium 38, the engine of webOS 3. `tests/cli/unit/spawn.test.mjs` checks the Windows command line of `tizen.bat` by simulating Windows; it has not run on Windows. The generated builds run in desktop browsers, which is why the feature matrix keeps their scene, input and service cells `preview`.

## Launch links

On Tizen the links service reads the app-control URI, or the Smart Hub preview PAYLOAD, at launch and on an appcontrol event. On webOS it reads launchParams and the details of webOSLaunch and webOSRelaunch. A string URL or an object with a url field passes through. Other parameter objects become a target URI such as `webos://deeplink?episode=12`. The web location remains available when the app starts without vendor parameters. Only those launch events are links: Back and Forward in the page's own history are the router's traversal, not a link to open. Vizio's launch parameters are not read. [Samsung Smart Hub preview](https://developer.samsung.com/smarttv/develop/guides/smart-hub-preview/implementing-public-preview.html) and [LG app lifecycle](https://webostv.developer.lge.com/develop/guides/app-lifecycle-management).

The Linux projects check runs the Tizen legacy assets and the extracted webOS legacy IPK in Chromium 38.0.2125.0 under Xvfb (`tests/cli/chromium38.sh`). It checks for painted Canvas 2D pixels, that the Lato font file loaded (`document.fonts.check('20px Lato')`), and activates a rendered plugin button. It also runs the WebGL build at the webOS 3 floor there: with the GPU process allowed, Xvfb's software GL gives the engine WebGL, and the check requires painted pixels and the plugin button; on a machine where the engine offers no WebGL, it requires the host's `Unable to create WebGL context` and no other error, which still proves the bundle parses. Vendor launch parameters are covered separately with simulated events.
