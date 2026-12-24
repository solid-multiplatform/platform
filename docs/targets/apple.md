# iOS and tvOS

Target names: `ios`, `apple-tv`.

## What it is built from

- Backend: the WebGL backend on a native canvas surface.
- Host: a NativeScript app. `nativeHost({ form: 'ios' | 'tvOS' })` from `hosts/nativescript` is a `HostDefinition`: the generated entry is `startApp(nativeHost(...), App, options)`. The host supplies `keys` and `text`; there is no fake `document`. Router history is kept in memory by the host. On iPhone the canvas exposes scene controls as UIKit accessibility elements, including their labels, traits, bounds and activation. tvOS has no scene semantics sink yet.
- Viewport: on tvOS `runAppleTV` binds it with `bindTVViewport` (`hosts/nativescript/tv-viewport.mjs`): the root view's `safeAreaInsets`, the overscan margin tvOS reserves, in the scene's design units (`Config.rendererOptions.appWidth`×`appHeight`, 1920×1080 by default). It never writes the renderer settings or resizes the scene, so a TV app is scaled as before; `Screen`, `Modal` and `Drawer` now keep their content inside that margin. It registers the root's `layoutChanged` event and the same safe-area observer view as iOS, and no keyboard or reduce-motion notification.
- Frames: the renderer's platform is `ApplePlatform` (`hosts/apple/platform.ts`), bound by `runIOS` and `runAppleTV`. Its frames come from one `CADisplayLink` that is paused whenever no frame is requested, so an idle scene wakes nothing, and that asks a ProMotion display for up to its maximum rate (an iPhone also needs `CADisableMinimumFrameDurationOnPhone` in its Info.plist, or it stays at 60 Hz). The renderer draws at `window.devicePixelRatio`, the screen's scale, unless the app sets `devicePhysicalPixelRatio`; on tvOS `viewport().scale` reports that ratio.
- Services: the host installs `appleServices({ form })` (`hosts/nativescript/providers/apple/manifest.ts`) when it starts; a service tvOS cannot provide is absent from the TV map. An app can still install `mobileServices(namespace, extensions)` from `@solid-multiplatform/platform/services/native` itself.
- CLI target: `targets/ios` or `targets/apple-tv`, a NativeScript project. A plugin is one Swift class shared by both targets; the build copies plugin Swift sources into `work/swift`.

## Build

```sh
corepack pnpm build ios        # ns build ios --emulator
corepack pnpm build apple-tv   # ns build tvos --emulator
```

The CLI builds for the simulator. You need macOS and Xcode; CI uses Xcode 26.3 on `macos-15`. `dev` is not available: install the app with `xcrun simctl`.

Building for a physical iPhone or Apple TV needs your own signing identity and is outside what the CLI does today.

## Back on iPhone

Swipe inward from the leading screen edge to handle Back. The gesture closes
an active overlay before navigating to the previous screen, using the same
Back dispatcher as the other hosts. When the current screen has no Back
action, the edge is available to the app’s own gestures.

## Remote on Apple TV

The Siri Remote's Menu (Back) button runs the host's Back dispatcher once per
press, however long it is held: screen handlers, then one Back through the
focus path (an open `Modal` closes), then the screen history. No `Backspace`
reaches the scene's keys. When nothing takes the press, at the root screen,
tvOS returns to the Home screen; there is no exit action of the app's own.
Arrows and Select arrive as keys on the host's key bridge, and a held arrow
repeats. Play/Pause is a tap of `MediaPlayPause`: `bindMediaKeys` and
`createShortcuts` listen on the same bridge through the `keyEvents` service,
and a Play/Pause no listener consumed is left to the system (for its media
controls). iOS feeds no keys yet, so it has no `keyEvents` service.

## How it is tested

- `apple` job (`test.yml`), once per target: `tests/cli/apple-smoke.sh` creates an app with `init`, adds a plugin and the video package, builds it, installs it in the newest runtime's iPhone 16 Pro or Apple TV 4K (3rd generation) simulator (`SOLID_SIM_MODEL` picks another; a runner image without that model falls back to its first iPhone or Apple TV with a warning), launches it and waits for the Swift plugin command to return its result through NativeScript.
- The same build is launched a second time with a services probe. It checks every installed service through the registry and fails on a service that does not work (the last recorded run: 22 passed on iOS, then still counting `keyEvents`, and 14 on tvOS). On tvOS `keyEvents` must listen on the host's key bridge, where a tapped `MediaPlayPause` reaches `bindMediaKeys` and an `ArrowUp` reaches `createShortcuts`; on iOS it must be absent. On tvOS it also fails unless the viewport is the 1920×1080 scene with a safe area on every edge. `simctl openurl` delivery and, on tvOS, a live colour-scheme change are reported as warnings and stay unverified.
- Idle, on both targets: `apple-smoke.sh <target> idle` launches the build with an idle probe (`SOLID_IDLE_PROBE`), a static scene with text and a bundled image. Once both are on screen the probe writes `idle-probe.json`: the screen's scale, native scale and maximum frame rate, `devicePixelRatio`, the renderer's ratio and frame period, and the GL drawing-buffer size. The step then fails when the app uses more than 1% CPU over 20 s, or when `sample` shows a display link firing on its main thread; it names the canvas plugin's own display link when that is the one. The sample is uploaded as the `idle-sample-<target>` artifact. It has not run in CI yet.
- On tvOS, `tests/cli/apple-ui-test.sh tvos` runs `tests/native-device/apple-probe/TVRemoteTests.swift` against the same build: XCUIRemote moves focus, Select opens a screen, Menu goes back one screen per press (held or not) and leaves the app at the root, and Play/Pause reaches `bindMediaKeys`. It has not run in CI yet.
- `unit` job: `tests/apple-providers.test.mjs` and `tests/apple-signing.test.mjs`, in Node with fakes. `tests/host/native-host.test.ts` checks that `nativeHost` forwards an established history and creates one when the bootstrap supplies none. `tests/apple-remote.test.tsx` drives the Siri Remote binding's recognizers against stand-ins for the tvOS runtime, with a real focus manager, `Modal` and screen history. `tests/apple-platform.test.ts` drives `ApplePlatform`'s display link one vsync at a time against stand-ins for Core Animation and UIKit. `tests/native/tv-viewport.test.mjs` and `tests/native/video-surface.test.mjs` cover the tvOS viewport scale and the scene layer's opacity around video.

The feature matrix marks these simulator checks `tested`: they are CI runs on the target. `device` is reserved for recorded runs outside CI, each cited by a record under [`docs/evidence/`](/evidence/README.md); there are no Apple runs of that kind.

What this does not cover:

- No test checks what the scene draws in the simulator. The launch test proves the app starts and the plugin bridge works; the services probe checks the services, not the picture.
- Physical Apple devices are not verified by this project.
- Accessibility semantics are absent on iOS and tvOS; `UIAccessibility` is not implemented.
- Push notifications are not verified end to end.

`apple-artifacts.yml` builds simulator packages when started by hand. It is not part of the tests.
