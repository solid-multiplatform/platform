# Roku

Target name: `roku`.

Roku does not run a browser. The scene runs on the device's JavaScript engine and draws with SceneGraph nodes.

## What it is built from

- Backend: `packages/renderer/roku` (`@solid-multiplatform/renderer/roku`). `SceneGraphRenderer` maps scene nodes to SceneGraph nodes, with its own animation, text layout, font and effect code.
- Host: `packages/platform/hosts/roku`. `rokuHost({ namespace })` is a `HostDefinition`, so the generated entry is `startApp(rokuHost(...), App, options)`; `rokuKeyMap` supplies the media keys. The host supplies router history in memory, so the router no longer reads a shimmed `window.history`. `rokuConfig({ title, entry, assets })` from `@solid-multiplatform/platform/roku/preset` configures the Roku SDK build. `@solid-multiplatform/platform/roku` is the channel entry.
- Services: the host installs `settings`, encrypted `secureStorage`, `deviceInfo`, `locale`, `links` (launch, running and resume), `lifecycle` with Instant Resume, `request` over the firmware's `fetch`, `keyEvents`, `memory`, `connectivity` and `mediaCapabilities`. Text entry is `@solid-multiplatform/platform/editor/roku`.
- CLI target: `targets/roku` with a `roku-config.ts`. Plugins are SceneGraph Tasks written in BrighterScript and compiled with `bsc`.

## Web-standard globals

The firmware's JavaScript runtime defines no `URL`, `URLSearchParams`, `TextDecoder`, `DOMException`, `Event`, `EventTarget` or `structuredClone`, and its `AbortController` throws when constructed (RSG SDK 2.19, `fetch-spec-deviations.md` A1 and G1). The build defines all of them but `structuredClone`: `rokuConfig` injects `hosts/web-standard/install.ts`, which runs before every other module of the bundle, and `package-zip.py` fails the build when the installer is missing or does not run first. Shared code and app code may use these globals as on the web. The firmware's own `TextEncoder` and `fetch` are kept; its `fetch` takes no `signal` (RQ2), so the host's `request` service rejects at once when the signal aborts or its `timeoutMs` deadline passes, and drops the firmware's later answer (the transfer itself runs to its end). The implementations are `@solid-multiplatform/platform/web-standard`, which the desktop host installs too; each module there says what of its standard it leaves out (internationalized domain names, object URLs, encodings other than UTF-8).

They cost about 38 KB of the minified bundle (the URL parser is half of it).

## Media capabilities

`mediaCapabilities.get()` asks the device once per session, on a SceneGraph Task thread (the `media-capabilities` op of `components/WorkerTask.brs`): `roDeviceInfo.CanDecodeVideo` for HEVC, VP9 and AV1, `CanDecodeAudio` for AAC, AC-3 and E-AC-3, `GetDrmInfoEx` for PlayReady and Widevine, and `GetDisplayProperties` for HDR10, Dolby Vision and HLG. `hosts/roku/media-capabilities.ts` maps the answers; it is exported from `@solid-multiplatform/platform/services/roku` (`rokuMediaCapabilities`, `rokuVideoFeatures`). A key the firmware does not answer, or a query that fails or takes over 2.5 s, takes the documented baseline: PlayReady and Widevine, H.264, AAC, HLS and DASH, no HEVC and no HDR. FairPlay is never reported. The video adapter's `features()` reads the same answers, every key true or false, and is undefined until they are in; its first call asks. Nothing is asked until one of them is used.

## Remote keys and text entry

SceneGraph sends one press and one release for a held key, nothing in between. The host repeats a held arrow itself, as a keyboard does: a `keydown` with `repeat` set after 400 ms, then every 110 ms, for as long as the app consumes the repeats. A repeat that nothing consumes (the end of a list), the key's release, another key's press, a system dialog taking the remote, an Instant Resume suspend or the anchor losing SceneGraph focus stops it, so its one timer exists only while a key is held. OK, Back and the media keys act once per press. `rokuHost({ keyRepeat: { delay, interval, keys } })` changes the timing or the keys; `keyRepeat: false` turns repeating off.

Text entry opens a system dialog. A one-time-code field (`purpose: 'one-time-code'`) opens the PIN pad (`StandardPinPadDialog`), which takes digits only, shown as typed, up to 8 of them (the field states no length, and the pad's own 4 would not fit a 6-digit code). Every other field opens the keyboard dialog (`StandardKeyboardDialog`), in its `numeric` domain for a number field (`TextField numeric`), `email` for an e-mail address and `password` for a password.

## Build

```sh
corepack pnpm build roku
```

Output: `targets/roku/dist-roku/solid-multiplatform.zip`, a developer ZIP to sideload. The build needs `python3` for the zip step. `dev` is not available; sideload with the device's developer tools.

## How it is tested

- `browser` job: `packages/platform/tests/webgl/conformance-roku.test.tsx` runs the scene conformance cases on the SceneGraph backend, and `fixture-roku.test.tsx` runs the shared app fixture on it. Both run in Chromium on a fake of the Roku SDK (`tests/webgl/scenegraph-sdk`). They test the backend's logic, not a device.
- `renderer` job: `packages/renderer/tests/roku-contract-props.test.mjs`, on fakes.
- `unit` job: `tests/roku-native-text.test.ts`, `tests/host-roku/keys.test.ts` (and `keys-focus.test.tsx`, a held Down walking a Column through the focus manager), `tests/host-roku/media-capabilities.test.ts` and `services.test.ts` (the capability mapping, one query per session, the request service's abort, deadline and headers), `tests/roku-video-bridge.test.ts` and `tests/roku-video.test.mjs`, in jsdom or Node. `tests/host/roku-suspend-keys.test.ts` suspends the app while an arrow repeats. `tests/host/roku-runtime.test.ts` takes away the globals the firmware lacks and runs screen history's Back restore, deep links, the network deadline and the maps fallback, without and then with the web-standard globals; it also runs the injected installer in a realm that has only the language's built-ins and the firmware's own globals.
- `projects` job: `tests/cli/projects-smoke.sh` builds `roku` from a generated app and checks that the ZIP contains the compiled plugin component.

No CI job runs a channel on a Roku device or on Roku OS.

## Device procedures

The device runs recorded on 2026-11-18 used a TCL 50S435 on Roku OS 16.0.4 at 1080p. Their raw result files are not in the repository; a redacted record of each run is under [`docs/evidence/`](/evidence/README.md), and those records are the evidence for the `device` cells in the [feature matrix](/features.md). The run of a generated starter on the TV was not recorded that way, so the starter cells are `preview`.

```sh
node packages/platform/tests/roku-device/run-conformance.mjs   # 15/15
node packages/platform/tests/roku-device/run-visual.mjs       # 26/26, and 26/26 with the forced image tier
node packages/platform/tests/roku-device/run-text.mjs         # 23/23
node packages/platform/tests/roku-device/run-host.mjs         # 48/48
node packages/platform/tests/roku-device/run-motion.mjs       # 9/9 (motion-verify-result.txt)
node packages/platform/tests/roku-device/run-video.mjs        # 16/16 (2026-11-19)
```

- `node packages/platform/tests/cli/roku-device-check.mjs` reads a device's state over ECP when `ROKU_DEV_IP` is set. It is read-only: it does not install or replace the channel. Without the variable it reports that and exits cleanly.
- `solid-platform certify roku <metrics.json>` compares a metrics file with the certification budgets in `src/sdk/certification.ts` and exits non-zero on a failure. Collecting the metrics is up to you.

Keep device addresses and credentials out of the repository.

## Not verified

- Animation of `x`, `y` and `alpha` runs on the SceneGraph render thread through `Animation` + `FloatFieldInterpolator`, every easing, spring, delay, repeat and loop baked into its keys; the baked path is tested on a fake of the SDK and ran on a TV on 2026-12-24 ([record](/evidence/2026-12-24-roku-baked-curves.md)): two curves SceneGraph has no name for and a delayed loop played where JavaScript read them, within 17 px of a 1400 px run. The first bake of a timing costs 8 to 41 ms of the app's thread on that TV (137 ms for the app's first). Colour and `scale` fall back to the JavaScript clock. Frame pacing during animation has not been measured.
- The video adapter owns a `Video` node beneath the app surface. DRM was not exercised (no licence server), and per-player volume is not available on SceneGraph (mute only).
- Clipping children to a rounded shape is not implemented.
- The image-fallback tier has only been forced on an OpenGL TV, never on a device that needs it.
- The host's key repeat and the dialog a numeric field opens have not run on a TV. `run-host.mjs` checks both (a 2 s hold, the PIN pad and the numeric keyboard); its last recorded run, on 2026-11-18, predates them. The dialog bridge has run only in a BrightScript simulator (`brs-node` 2.7.3), not on a TV.
- The `media-capabilities` query and an aborted request ran on the TV on 2026-12-24 ([record](/evidence/2026-12-24-roku-host-capabilities.md)): the answers matched what the firmware reported, in 25 ms (31 ms on a second run), and the settled fixture then drew no frame in 10 s. Only the console was read; `run-host.mjs` with its two new checks has not run. A query that fails or times out on a device has not been seen.
- The web-standard globals have not run on a TV. They are lowered by the SDK's Babel pass and compile with its `hermesc` 0.12, and their tests pass in that lowered form in Node; no device run has used them yet.
- `HashRouter` does not load: `@solidjs/router`, which it wraps, reads `window.history` when its module is evaluated (`dist/index.js` line 43), and the device has no `window`. Seen in Node with the device's globals, not yet on a TV.
