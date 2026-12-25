# Roku

Target name: `roku`.

Roku does not run a browser. The scene runs on the device's JavaScript engine and draws with SceneGraph nodes.

## What it is built from

- Backend: `packages/renderer/roku` (`@solid-multiplatform/renderer/roku`). `SceneGraphRenderer` maps scene nodes to SceneGraph nodes, with its own animation, text layout, font and effect code.
- Host: `packages/platform/hosts/roku`. `rokuHost({ namespace })` is a `HostDefinition`, so the generated entry is `startApp(rokuHost(...), App, options)`; `rokuKeyMap` supplies the media keys. The host supplies router history in memory, so the router no longer reads a shimmed `window.history`. `rokuConfig({ title, entry, assets })` from `@solid-multiplatform/platform/roku/preset` configures the Roku SDK build; in an app it takes the version, icons and splash from the app config (see [Build](#build)). `@solid-multiplatform/platform/roku` is the channel entry.
- Services: the host installs `settings`, encrypted `secureStorage`, `deviceInfo`, `locale`, `links` (launch, running and resume), `request` over the firmware's `fetch` (it rejects on abort and at the `timeoutMs` deadline), `keyEvents` (held arrows repeat, see [Remote keys](#remote-keys-and-text-entry)), `memory`, `connectivity`, `mediaCapabilities` (asked of the device, see [Media capabilities](#media-capabilities)), `launch` (the certification beacons, see [Launch beacons](#launch-beacons)), `mediaSession` (the remote's transport keys, Play/Pause, Rewind, Fast Forward and Instant Replay, reach the handlers an app or a `<Video>` sets; none is listened for until one is set) and `videoSurface` (the scene's one `Video` node, moved and sized to the `<Video>` element; see [Video](/video.md#on-roku)). `lifecycle` reports suspend and resume only in a channel that opts in to Instant Resume (`rokuConfig({ instantResume: true })`); without it the app is always active and no event comes. Text entry is `@solid-multiplatform/platform/editor/roku`. With Audio Guide on, the host supplies a semantics sink (see [Audio Guide](#audio-guide)).
- CLI target: `targets/roku` with a `roku-config.ts`. Plugins are SceneGraph Tasks written in BrighterScript and compiled with `bsc`.

## Web-standard globals

The firmware's JavaScript runtime defines no `URL`, `URLSearchParams`, `TextDecoder`, `DOMException`, `Event`, `EventTarget` or `structuredClone`, and its `AbortController` throws when constructed (RSG SDK 2.19, `fetch-spec-deviations.md` A1 and G1). The build defines all of them but `structuredClone`: `rokuConfig` injects `hosts/web-standard/install.ts`, which runs before every other module of the bundle, and `package-zip.py` fails the build when the installer is missing or does not run first. Shared code and app code may use these globals as on the web. The firmware's own `TextEncoder` and `fetch` are kept; its `fetch` takes no `signal` (RQ2), so the host's `request` service rejects at once when the signal aborts or its `timeoutMs` deadline passes, and drops the firmware's later answer (the transfer itself runs to its end). The implementations are `@solid-multiplatform/platform/web-standard`, which the desktop host installs too; each module there says what of its standard it leaves out (internationalized domain names, object URLs, encodings other than UTF-8).

They cost about 38 KB of the minified bundle (the URL parser is half of it).

## Media capabilities

`mediaCapabilities.get()` asks the device once per session, on a SceneGraph Task thread (the `media-capabilities` op of `components/WorkerTask.brs`): `roDeviceInfo.CanDecodeVideo` for HEVC, VP9 and AV1, `CanDecodeAudio` for AAC, AC-3 and E-AC-3, `GetDrmInfoEx` for PlayReady and Widevine, and `GetDisplayProperties` for HDR10, Dolby Vision and HLG. `hosts/roku/media-capabilities.ts` maps the answers; it is exported from `@solid-multiplatform/platform/services/roku` (`rokuMediaCapabilities`, `rokuVideoFeatures`). A key the firmware does not answer, or a query that fails or takes over 2.5 s, takes the documented baseline: PlayReady and Widevine, H.264, AAC, HLS and DASH, no HEVC and no HDR. FairPlay is never reported. The video adapter's `features()` reads the same answers, every key true or false, and is undefined until they are in; its first call asks. Nothing is asked until one of them is used.

## Remote keys and text entry

SceneGraph sends one press and one release for a held key, nothing in between. The host repeats a held arrow itself, as a keyboard does: a `keydown` with `repeat` set after 400 ms, then every 110 ms, for as long as the app consumes the repeats. A repeat that nothing consumes (the end of a list), the key's release, another key's press, a system dialog taking the remote, an Instant Resume suspend or the anchor losing SceneGraph focus stops it, so its one timer exists only while a key is held. OK, Back and the media keys act once per press. `rokuHost({ keyRepeat: { delay, interval, keys } })` changes the timing or the keys; `keyRepeat: false` turns repeating off.

Text entry opens a system dialog. A one-time-code field (`purpose: 'one-time-code'`) opens the PIN pad (`StandardPinPadDialog`), which takes digits only, shown as typed, up to 8 of them (the field states no length, and the pad's own 4 would not fit a 6-digit code). Every other field opens the keyboard dialog (`StandardKeyboardDialog`), in its `numeric` domain for a number field (`TextField numeric`), `email` for an e-mail address and `password` for a password.

## Launch beacons

Roku's certification times a launch from the press of the app's tile to the `AppLaunchComplete` beacon, which belongs where the home screen is drawn and takes input, or where playback starts for a deep link into a video. By default (`rokuHost({ launch: 'first-frame' })`) the host sends it when the scene has written the app's first render, which may be a loading screen. It does not wait for the scene to settle: a looping run on that screen (a spinner) never lets it.

An app whose home screen gets its content after the first frame starts the host with `rokuHost({ launch: 'manual' })` and says when the launch is complete, with the `launch` service's functions:

```ts
import {
  launchDialog,
  launchReady,
} from '@solid-multiplatform/platform/launch';

export function onHomeContent(): void {
  launchReady();
}

export function onDeepLinkPlayback(): void {
  launchReady({ after: 'playback' });
}

export function onSignInShown(shown: boolean): void {
  launchDialog(shown ? 'start' : 'end');
}
```

- `launchReady()` sends the beacon once; a later call does nothing. With `after: 'playback'` it is sent on the video layer's next `playing` state, or at once if the video plays already; buffering does not count. If playback fails, call `launchReady()` on the screen shown instead.
- The firmware holds the beacon until the scene's next render pass and times it there (`Pending Render Pass`, then `Duration(...)` on the console). A playing video is not one: with `after: 'playback'`, change the screen as playback starts (hide the loading indicator), or the beacon stays pending. Seen on a TV ([record](/evidence/2026-12-24-roku-launch-beacons.md)).
- `launchDialog('start')` and `launchDialog('end')` send `AppDialogInitiate` and `AppDialogComplete` around a dialog the user answers before home (sign-in, profile choice), so the time spent in it does not count. They belong before the launch completes: a call after it, an `end` with no dialog open or a second `start` is reported on the console (`ROKU_LAUNCH`) and sends nothing. A launch completed while a dialog is open ends the dialog first.
- In `first-frame` mode `launchReady()` does nothing, and a dialog can be marked only before the first frame.
- In `manual` mode the app calls `launchReady()` on every path, an error screen of its own included: without it the firmware gets no launch beacon. A boot error (the host's red screen) completes the launch at once in either mode.

Both functions do nothing on other targets, so shared code calls them everywhere. Nothing waits on a timer: in `manual` mode the host follows the video layer's state events until the launch is complete, and nothing after it.

## Audio Guide

Audio Guide is Roku's screen reader (Settings > Accessibility). When it is on as the app starts, the host supplies a semantics sink (`hosts/roku/semantics.ts`) and the scene's semantics (`src/sdk/semantics.ts`: a node's `role`, `ariaLabel`, `ariaChecked` and the rest, or a node with `onEnter` as a button named by its text) reach the firmware's `AudioGuide`:

- When the focus moves to a control, it is said once, flushing what was being said: its name, a word for its role, its states, its value and its description, separated by commas ("Subtitles, switch, on", "Season 2, tab, selected", "Volume, slider, 50 percent"). A value is the node's `ariaValueText`, else its position in `ariaValueMin` to `ariaValueMax` as a percentage, else `ariaValueNow`.
- When the focus enters a dialog, the dialog is said first: "Delete profile?, alert, Yes, button". Moving inside it does not say it again.
- A change of the focused control says what changed ("checked", "60 percent", a new name).
- A live region (`ariaLive`) says its name when it appears with one (a `Toast`) and when the name changes; `assertive` flushes what was being said, `polite` waits for it. It is said in the next task, by a one-shot timer that only such a change arms, so that the focus moving with it (the dialog that showed the toast closes) does not cut it off.
- An app that cannot start says so ("This app could not start"), since the firmware does not read the error screen.

The host asks the firmware's `TextToSpeech` whether Audio Guide is on once, as the app starts; it is a synchronous call. Off, there is no sink: the scene keeps no semantics and nothing is registered with the firmware. Turned on while the app runs, it takes effect at the next launch. Turned off while the app runs (TextToSpeech's `Enabled` event), the sink stops speaking, and speaks again if it is turned back on.

While there is a sink, the anchor's key handler, the SceneGraph node that holds the focus and every label of the app, has `muteAudioGuide` set: the host says what is focused, and the firmware's own reading of that node is turned off. A failed `AudioGuide.say` is reported on the console (`ROKU_A11Y`) and the app goes on; if the firmware refuses at start, the app starts with no sink and the firmware's reading stays on.

Not said: the position in a list ("3 of 20"), because the scene's semantics do not carry it; the words are English whatever the device's language.

## Build

```sh
corepack pnpm build roku
```

Output: `targets/roku/dist-roku/solid-multiplatform.zip`, a developer ZIP to sideload. The build needs `python3` for the zip step. `dev` is not available; `solid-platform run roku` builds, sideloads and launches it.

The manifest takes the app's branding from `solid-platform.config.json` when the Roku project is the app's `targets/roku` (`rokuConfig` in `hosts/roku/preset.mjs`); what `roku-config.ts` passes wins, for icons and splash size by size:

- `version` becomes `major_version`, `minor_version` and `build_version`. A prerelease suffix (`2.3.4-beta.1`) is dropped, as the Tizen and webOS packages drop it, so 2.3.4-beta.1 and 2.3.4 are the same version to Roku. Without a version the manifest says 1.0.1.
- `icons` and `splash` must have Roku's exact sizes: the home screen icons are 540x405 (`roku-fhd`) and 290x218 (`roku-hd`), the splash screens 1920x1080 (`roku-fhd`), 1280x720 (`roku-hd`) and 720x480 (`roku-sd`). An entry named `roku-fhd`, `roku-hd` or `roku-sd`, or by its dimension (`540x405`), is used for that size and fails the build when the PNG has another size. A generic file (the setting itself when it is one path, or its `roku` or `default` entry) is used for each size its PNG header matches. A generic file that matches none, such as a 1024x1024 phone icon, is left out, and the firmware's default image is shown for a size nothing fills; the build warns once when the channel gets no icon (or no splash) at all.

```json
{
  "version": "2.3.4",
  "icons": {
    "default": "art/icon.png",
    "roku-fhd": "art/roku-540x405.png",
    "roku-hd": "art/roku-290x218.png"
  },
  "splash": { "roku-fhd": "art/splash-1920x1080.png" }
}
```

A ZIP over the package budget (`ROKU_CERTIFICATION_BUDGETS.packageBytes` in `src/sdk/certification.ts`, 4 MiB) gets a warning from `build`; `package` refuses it. The figure is an internal target: developers report a 4 MB limit in Roku's static analysis, which we have not found in Roku's own documentation.

## Package and sign

```sh
ROKU_SIGNING_PASSWORD=... corepack pnpm platform package roku
```

`package roku` builds, checks the ZIP against the package budget, sideloads it to the Roku named by `ROKU_DEV_IP`, signs it there with the key the device was keyed with, and downloads the signed package to `targets/roku/dist-package/<name>-<version>.pkg`, the version being the one in the built manifest (not beside the ZIP: every build empties `dist-roku`). Before it sideloads, it prints that this replaces the app in the device's developer slot. The device must already hold your signing key (`genkey`, or a rekey with your key package); the CLI never keys a device.

The signing key's password is read from the environment variable that `signing.roku.passwordEnv` names in the app config, `ROKU_SIGNING_PASSWORD` (the SDK's own name for it) by default. It is sent only in the signing request: it is never printed, logged or put in an error, and `doctor roku` says only whether the variable is set. The request is the one the SDK's `rk device package sign` sends (`POST /plugin_package`, then `GET /pkgs/<name>.pkg`), made by `signPackage` in `packages/platform/cli/roku-device.mjs` without calling `rk`.

The RSG SDK says that during its beta, apps built with it cannot be published to the Roku Streaming Store (`documentation/getting-started/overview.md` in the SDK); until then a signed package is for testing and distribution outside the store.

## How it is tested

- `browser` job: `packages/platform/tests/webgl/conformance-roku.test.tsx` runs the scene conformance cases on the SceneGraph backend, and `fixture-roku.test.tsx` runs the shared app fixture on it. Both run in Chromium on a fake of the Roku SDK (`tests/webgl/scenegraph-sdk`). They test the backend's logic, not a device.
- `renderer` job: `packages/renderer/tests/roku-contract-props.test.mjs`, on fakes.
- `unit` job: `tests/roku-native-text.test.ts`, `tests/host-roku/keys.test.ts` (and `keys-focus.test.tsx`, a held Down walking a Column through the focus manager), `tests/host-roku/media-capabilities.test.ts` and `services.test.ts` (the capability mapping, one query per session, the request service's abort, deadline and headers), `tests/host-roku/launch.test.ts` (the launch beacons in each mode, waiting for playback, dialog order and misuse, no timer), `tests/host-roku/semantics.test.ts` (what Audio Guide says for each role and state, when focus, entering a dialog, a live region and a change of the focused control speak, no sink and nothing registered with Audio Guide off, silence after it is turned off, no timer but a live region's one-shot), `tests/roku-video.test.mjs` (the video surface and player over a model of `SolidVideo.brs`), in jsdom or Node. `tests/host/roku-suspend-keys.test.ts` suspends the app while an arrow repeats. `tests/host/roku-launch-anchor.test.tsx` mounts the anchor with the SDK faked: the first frame, `launchReady()` and the video layer's events in each launch mode, and a boot error in the app's start or first render drawing the error screen and completing the launch at once. `tests/host/roku-semantics-anchor.test.tsx` starts an app over the anchor and the real SceneGraph backend on the renderer's device fake: with Audio Guide on, the remote's Down and OK speak the focused control and the key handler mutes the firmware's own reading; off, the app gets no sink and the scene keeps no semantics; an `AudioGuide.say` that throws is reported without stopping the next focus from being said; an `Alert` says its title, the `Toast` it leaves is said after the focus returns, and an app that cannot start says so. `tests/host/roku-launch-scene.test.tsx` mounts it over the real SceneGraph backend on the renderer's device fake: the beacon goes out after the first flush though a looping spinner keeps the scene from settling, and a later failure is reported, not drawn over the app. `tests/host/roku-runtime.test.ts` takes away the globals the firmware lacks and runs screen history's Back restore, deep links, the network deadline and the maps fallback, without and then with the web-standard globals; it also runs the injected installer in a realm that has only the language's built-ins and the firmware's own globals. `tests/contract-certification.test.ts` holds the certification gate to its budgets and fails a metric that is missing, not a number or negative.
- `unit` job, CLI: `tests/cli/unit/roku-branding.test.mjs` runs `rokuConfig` in an app's `targets/roku` (version, named and generic icons and splash, the warning, explicit values winning); `roku-package.test.mjs` runs `package roku`, the build's size warning, `doctor roku` and `certify roku` against a faked Roku, and checks that the signing password appears in no output; `roku-sign.test.mjs` runs `signPackage` against a local server that answers as the developer web server does (digest authentication, the form, the download, the device's error pages).
- `projects` job: `tests/cli/projects-smoke.sh` builds `roku` from a generated app and checks that the ZIP contains the compiled plugin component.

No CI job runs a channel on a Roku device or on Roku OS.

## Device procedures

The device runners build a fixture app, install it in the developer slot of the Roku named by `ROKU_DEV_IP`, drive it with ECP and read the console. Each replaces whatever is in the developer slot, exits non-zero on a failed probe, and puts back the app that was on screen unless given `--keep`. Their raw output is not in the repository; a redacted record of each recorded run is under [`docs/evidence/`](/evidence/README.md), with its date, device, OS and counts, and those records are the evidence for the `device` cells in the [feature matrix](/features.md). The run of a generated starter on the TV was not recorded that way, so the starter cells are `preview`.

| Runner (`packages/platform/tests/`)          | What it proves                                                                                                                                                                                                                                 | Last record                                                                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roku-device/run-conformance.mjs`            | The shared scene conformance cases pass on the SceneGraph backend on the device.                                                                                                                                                               | [2026-11-18](/evidence/2026-11-18-roku-conformance.md)                                                                                                                                             |
| `roku-device/run-visual.mjs [--tier assets]` | Rounded corners, borders, gradients, corner colours, a shadow, clipping and text match the WebGL geometry in a screenshot; `--tier assets` holds the backend to its image tier.                                                                | [2026-11-18](/evidence/2026-11-18-roku-visual.md)                                                                                                                                                  |
| `roku-device/run-text.mjs`                   | Alignment, wrapping, `maxLines`, letter spacing, line height and a flex row laid out from a text's width match the font files and the device's own `getFontMeasure()`; settled text schedules nothing.                                         | [2026-11-18](/evidence/2026-11-18-roku-text.md)                                                                                                                                                    |
| `roku-device/run-host.mjs`                   | The host as a user and the firmware drive it: keys and Back, held-key repeat, launch and input deep links, a relaunch, a launch that throws, the numeric dialogs and the services the host installs.                                           | [2026-11-18](/evidence/2026-11-18-roku-host.md) (before key repeat and the numeric dialogs); [2026-12-24](/evidence/2026-12-24-roku-host-capabilities.md) for media capabilities and request abort |
| `roku-device/run-motion.mjs`                 | `x` and `alpha` animate on the render thread: pauses, completion and interrupt positions in screenshots, and no JavaScript timer while animating or after.                                                                                     | [2026-11-18](/evidence/2026-11-18-roku-motion.md)                                                                                                                                                  |
| `roku-device/run-video.mjs`                  | The video player, through the lab with a lease on `roku`: a paused open unseen and unheard until ready, play and pause, the end and a restart, a 404, five quick loads, caption and audio track selection on HLS, teardown with no timer left. | [2026-12-24](/evidence/2026-12-24-roku-video.md)                                                                                                                                                   |
| `performance/run-pacing.mjs --case <case>`   | Frame pacing on the render thread from a Perfetto trace (dropped frames, swap-to-swap percentiles) for `steady`, `animation` and `block`, and for `idle` that a settled scene wakes nothing.                                                   | [Performance](/performance.md#measure-on-roku) (2026-11-19)                                                                                                                                        |
| `cli/roku-device-check.mjs`                  | Reads the device's state over ECP; read-only, it installs nothing.                                                                                                                                                                             | none                                                                                                                                                                                               |

`solid-platform certify roku <metrics.json>` compares a metrics file with the budgets in `src/sdk/certification.ts` and exits 1 on a failure. Every metric (`launchMs`, `sceneSwitchMs`, `keyResponseMs`, `packageBytes`) is required: one that is absent, not a finite number or negative fails as `missing`. The launch and key-response budgets are Roku's published figures (15 s to a rendered home screen on a Streaming Stick+, a 250 ms response to a remote key); the scene-switch and package budgets are internal targets. Collecting the metrics is up to you.

| Variable                | Used by                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `ROKU_DEV_IP`           | Every device command and runner: the Roku's address.                                                         |
| `ROKU_DEV_PASSWORD`     | The developer web server's password (digest authentication).                                                 |
| `ROKU_DEV_USERNAME`     | Its user name; `rokudev` when unset.                                                                         |
| `ROKU_SIGNING_PASSWORD` | `package roku`: the signing key's password (or the variable `signing.roku.passwordEnv` names).               |
| `TRACE_PROCESSOR`       | `run-pacing.mjs`: the `trace_processor_shell` that analyses the trace, before `PATH` and the Perfetto cache. |

Agents working in this repository reach the TV only through `scripts/lab/lab.mjs roku` (`scripts/lab/README.md`), which queues them and records what it replaces in the developer slot. Keep device addresses and credentials out of the repository.

## Not verified

- Animation of `x`, `y` and `alpha` runs on the SceneGraph render thread through pooled `Animation` + field interpolator pairs on each node's own `translation` and `opacity`, played by one `SolidMotion` node per renderer, every easing, spring, delay, repeat and loop baked into its keys. That driver is tested on a fake of the SDK only; the baked curves, then played by a component per node, ran on a TV on 2026-12-24 ([record](/evidence/2026-12-24-roku-baked-curves.md)): two curves SceneGraph has no name for and a delayed loop played where JavaScript read them, within 17 px of a 1400 px run. The first bake of a timing costs 8 to 41 ms of the app's thread on that TV (137 ms for the app's first). Colour and `scale` fall back to the JavaScript clock. Frame pacing was measured on the render thread on 2026-11-19, before the curves were baked, one pass per case ([Performance](/performance.md#measure-on-roku)): 6 to 28 frames in 60 s took over 17.67 ms, so the zero-missed-frames rule is not met yet.
- The video player drives the host's `Video` node beneath the app surface ([record](/evidence/2026-12-24-roku-video.md)). DRM was not exercised (no licence server), and per-player volume is not available on SceneGraph (mute only).
- Clipping children to a rounded shape is not implemented.
- The image-fallback tier has only been forced on an OpenGL TV, never on a device that needs it.
- The host's key repeat and the dialog a numeric field opens have not run on a TV. `run-host.mjs` checks both (a 2 s hold, the PIN pad and the numeric keyboard); its last recorded run, on 2026-11-18, predates them. The dialog bridge has run only in a BrightScript simulator (`brs-node` 2.7.3), not on a TV.
- The `media-capabilities` query and an aborted request ran on the TV on 2026-12-24 ([record](/evidence/2026-12-24-roku-host-capabilities.md)): the answers matched what the firmware reported, in 25 ms (31 ms on a second run), and the settled fixture then drew no frame in 10 s. Only the console was read; `run-host.mjs` with its two new checks has not run. A query that fails or times out on a device has not been seen.
- The web-standard globals have not run on a TV. They are lowered by the SDK's Babel pass and compile with its `hermesc` 0.12, and their tests pass in that lowered form in Node; no device run has used them yet.
- `HashRouter` does not load: `@solidjs/router`, which it wraps, reads `window.history` when its module is evaluated (`dist/index.js` line 43), and the device has no `window`. Seen in Node with the device's globals, not yet on a TV.
- `package roku` has not run on a device: signing needs a Roku keyed with the owner's key and that key's password. The request and the answers it reads follow the SDK's `rk device package sign` and are tested against a local server, not against firmware. The size budget's figure is unverified (see [Build](#build)).
- The launch beacons were read on one TV ([record](/evidence/2026-12-24-roku-launch-beacons.md)), but not with a default-mode first screen that loops (the renderer's device fake covers it), and `after: 'playback'` not since the video bridge became `components/SolidVideo.brs`, which ends an open with a `ready` event: the launch reads it, tested on fakes only. In `first-frame` mode the beacon goes after the first flush of the app's nodes; a flush split by the time budget may leave part of the first screen for the next one.
- Audio Guide has not been heard on a TV. `tests/roku-device/a11y-app.tsx` (built with `examples/roku/a11y.roku-config.ts`) logs what the host asks of TextToSpeech and says to AudioGuide, and with the launch parameter `force=1` runs the sink whatever the setting is; on 2026-12-24 the TV started no JavaScript app (every launch stopped after `AppCompileComplete`), so it has not run. Not known: whether `TextToSpeech.isEnabled()` follows the Audio Guide setting (the host's no-cost path rests on it returning false when Audio Guide is off), whether `muteAudioGuide` on the key handler silences the firmware's reading of the labels under it, and whether `isEnabled()` has its new value when the `Enabled` event arrives.
- Icons and splash from the app config have not been looked at on a TV; their sizes are checked at build time only. A channel branded that way installed and launched on the TV, which reported its version from the config ([record](/evidence/2026-12-24-roku-branded-channel.md)).
