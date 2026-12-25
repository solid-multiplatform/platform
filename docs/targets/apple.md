# iOS and tvOS

Target names: `ios`, `apple-tv`.

## What it is built from

- Backend: the WebGL backend on a native canvas surface.
- Host: a NativeScript app. `nativeHost({ form: 'ios' | 'tvOS' })` from `hosts/nativescript` is a `HostDefinition`: the generated entry is `startApp(nativeHost(...), App, options)`. The host supplies `keys` and `text`; there is no fake `document`. Router history is kept in memory by the host. On iPhone the canvas exposes scene controls as UIKit accessibility elements, including their labels, traits, bounds and activation. tvOS has no scene semantics sink yet.
- Viewport: on tvOS `runAppleTV` binds it with `bindTVViewport` (`hosts/nativescript/tv-viewport.mjs`): the root view's `safeAreaInsets`, the overscan margin tvOS reserves, in the scene's design units (`Config.rendererOptions.appWidth`×`appHeight`, 1920×1080 by default). It never writes the renderer settings or resizes the scene, so a TV app is scaled as before; `Screen`, `Modal` and `Drawer` now keep their content inside that margin. It registers the root's `layoutChanged` event, the same safe-area observer view as iOS and the Reduce Motion notification, and no keyboard notification.
- Frames: the renderer's platform is `ApplePlatform` (`hosts/apple/platform.ts`), bound by `runIOS` and `runAppleTV`. Its frames come from one `CADisplayLink` that is paused whenever no frame is requested, so an idle scene wakes nothing, and that asks a ProMotion display for up to its maximum rate (an iPhone also needs `CADisableMinimumFrameDurationOnPhone` in its Info.plist, or it stays at 60 Hz; the build writes it, see below). The renderer draws at `window.devicePixelRatio`, the screen's scale, unless the app sets `devicePhysicalPixelRatio`; on tvOS `viewport().scale` reports that ratio.
- Services: the host installs `appleServices({ form })` (`hosts/nativescript/providers/apple/manifest.ts`) when it starts; a service tvOS cannot provide is absent from the TV map. On iOS biometrics and geolocation are installed only when the app's Info.plist has their usage description. An app can still install `mobileServices(namespace, extensions)` from `@solid-multiplatform/platform/services/native` itself.
- System settings: the `colorScheme` service reports the screen's light or dark appearance and each change (a trait registration on iOS and tvOS 17 and later, a view in the window that hears trait changes before that); the iOS root view's dark override is for the native controls it hosts and is never read as the scheme. The `preferences` service reads Dynamic Type (UIKit's own scale for body text, which the SDK clamps to 0.5–3), Bold Text, Increase Contrast (Darken Colors) and Reduce Motion, and the app shell binds them to `useTextScale`, `useBoldText`, `useHighContrast` and `wantsReducedMotion` at start and on every change; it observes the four notifications only while bound (`providers/apple/preferences.ts`). The `speech` service posts an announcement to VoiceOver when it runs. The `memory` service's `subscribe` reports UIKit's memory warning as `critical`; nothing in the SDK frees memory on it yet.
- CLI target: `targets/ios` or `targets/apple-tv`, a NativeScript project. A plugin is one Swift class shared by both targets; the build copies plugin Swift sources into `work/swift`.

## Build

```sh
corepack pnpm build ios        # ns build ios --emulator
corepack pnpm build apple-tv   # ns build tvos --emulator
```

The CLI builds for the simulator. You need macOS and Xcode; CI uses Xcode 26.3 on `macos-15`.

## Info.plist

`targets/<target>/App_Resources/iOS/Info.plist` (or `tvOS/`) is the app's own file. Every build brings it up to date (`cli/apple-plist.mjs`): each entry the build writes sits between `<!-- solid-platform:apple:<key>:start -->` and `...:end -->` comments, a key the author wrote is never changed, moved or removed, and an entry the config no longer asks for is removed. It writes:

- `UIApplicationSceneManifest` with `UIApplicationSupportsMultipleScenes` false: the app runs under UIKit's scene life cycle, which apps built with the iOS 27 and tvOS 27 SDKs must use or they do not launch. NativeScript core supplies the scene's configuration and delegate when the manifest is there, so it names no delegate class.
- iOS: `CADisableMinimumFrameDurationOnPhone`, so a ProMotion iPhone runs the renderer's display link above 60 Hz.
- tvOS: `UIUserInterfaceStyle` `Automatic`, so the app follows the Apple TV's light or dark appearance (`colorScheme`).
- iOS: the video settings, `SolidVideoPictureInPicture` and `SolidVideoBackgroundPlayback`, with the `audio` background mode they need.
- The background modes of the services listed in `services` of `solid-platform.config.json`: `remote-notification` for `push`, `fetch` for `jobs`. The media session needs none: playing on in the background is `video.backgroundPlayback`, and App Review refuses the `audio` mode in an app that plays nothing audible there.

A new app's starter plists already carry the first three. The build fails when a listed service needs a key only the app can write: `NSFaceIDUsageDescription` for `biometrics`, `NSLocationWhenInUseUsageDescription` for `geolocation` (the sentence iOS shows when it asks; it is localized from the app's `InfoPlist.strings`), and `BGTaskSchedulerPermittedIdentifiers` for `jobs`. The error names the key and the file. A listed service with no provider on the target (calendar, contacts or sensors, every phone-only service on tvOS) is reported as a warning. At run time iOS installs biometrics and geolocation only when the running app's Info.plist has their usage description, so an app without it reports them `unavailable`. `dev` is not available: install the app with `xcrun simctl`.

Building for a physical iPhone or Apple TV needs your own signing identity and is outside what the CLI does today.

## Back on iPhone

Swipe inward from the leading screen edge to handle Back. The gesture closes
an active overlay before navigating to the previous screen, using the same
Back dispatcher as the other hosts. When the current screen has no Back
action, the edge is available to the app’s own gestures.

## Keyboard on iPhone and iPad

A hardware keyboard (an iPad's Magic Keyboard, any Bluetooth keyboard) drives
the scene as a browser's does. The scene's view controller is the first
responder whenever nothing else has the keys, and its presses arrive as keys
on the host's key bridge: arrows (a held arrow repeats), Enter, Space, Tab,
Escape, Backspace, Page Up and Down, Home, End, letters and digits, each with Shift,
Control, Option and Command. Tab and Shift+Tab move focus through the scene's
controls, and Space presses a button. Escape closes a dialog or a menu and
never goes back a screen, as in a browser; Backspace stays a text key.
`createShortcuts` and `bindMediaKeys` listen on the bridge through the
`keyEvents` service, with Command as `Mod`. A press the app does not name, or
that no listener consumed, goes on to the system, so its shortcuts keep
working. While a native text field edits, it has the keys; when it ends
editing, the scene takes them back. Trackpad scrolling and pointer hover are
not bound yet.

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
controls).

The touch surface moves focus with the finger. Every 300 points of travel
along the axis the finger moved along first is one arrow, in either
direction; the arrow is held while the finger glides (one `keydown`, then
repeats, so a list follows it as it follows a held arrow). A flick coasts on
after the finger lifts, slowing as a `UIScrollView` decelerates (0.998 per
ms) and ending where its deceleration does, at UIKit's velocity floor; the
next touch, any button, suspending the app or Reduce Motion (no coast at
all) stops it, and nothing is scheduled once it is over. Steps come at most
one a frame: a finger or a flick fast enough to pass two boundaries in one
frame has the second raised a frame later, so focus moves by every one. A
finger clicking the surface steps nothing.
`bindRemote`'s `stepDistance` and `decay` options change the two numbers,
which are not tuned on a Siri Remote yet.

## How it is tested

- `apple` job (`test.yml`), once per target: `tests/cli/apple-smoke.sh` creates an app with `init`, adds a plugin and the video package, builds it, installs it in the newest runtime's iPhone 16 Pro or Apple TV 4K (3rd generation) simulator (`SOLID_SIM_MODEL` picks another; a runner image without that model falls back to its first iPhone or Apple TV with a warning), launches it and waits for the Swift plugin command to return its result through NativeScript.
- The same build is launched a second time with a services probe. It checks every installed service through the registry and fails on a service that does not work (the last recorded run: 22 passed on iOS, then still counting `keyEvents`, and 14 on tvOS). On both `keyEvents` must listen on the host's key bridge, where a tapped `MediaPlayPause` reaches `bindMediaKeys` and an `ArrowUp` and a Command-K reach `createShortcuts`. On tvOS it also fails unless the viewport is the 1920×1080 scene with a safe area on every edge. `simctl openurl` delivery and, on tvOS, a live colour-scheme change are reported as warnings and stay unverified. On both targets `useColorScheme()` must keep the system's scheme after a layout event (the script launches iOS light, so a scheme read from the root view pinned dark would fail) and follow the appearance change, and a posted memory warning must reach the `memory` subscriber as `critical` once and not after it stopped. The script launches at the largest accessibility text size and then switches to the default size and turns on Increase Contrast with `simctl ui`: on iOS `useTextScale()` must be over 2.5 at launch and about 1 after the switch, and `useHighContrast()` must turn true; on tvOS, or where `simctl ui` refuses a setting, these are warnings, but tvOS fails unless `useTextScale()` is about 1 at the default size, so a TV app keeps its design size (a warning only when the switch back never reached the running app, which the content size category it records shows). The text size and contrast are put back when the script ends. None of these checks has run in CI yet.
- Idle, on both targets: `apple-smoke.sh <target> idle` launches the build with an idle probe (`SOLID_IDLE_PROBE`), a static scene with text and a bundled image. Once both are on screen the probe writes `idle-probe.json`: the screen's scale, native scale and maximum frame rate, `devicePixelRatio`, the renderer's ratio and frame period, and the GL drawing-buffer size. The step then fails when the app uses more than 1% CPU over 20 s, or when `sample` shows a display link firing on its main thread; it names the canvas plugin's own display link when that is the one. The sample is uploaded as the `idle-sample-<target>` artifact. It has not run in CI yet.
- Scene life cycle, on both targets: the services probe records the Info.plist scene manifest, the connected scenes, whether NativeScript's window is in a scene and the scene's delegate class; `check.mjs` fails unless the manifest is there, one scene is connected, the window is in it and the scene has a delegate, NativeScript's: on iOS 13 and later a legacy app's window is in a scene too. The launch phase then fails if the simulator log of the app since the phase started has UIKit's warning for a legacy app (`UIScene lifecycle will soon be required`, or `does not adopt UIScene lifecycle` before iOS 26), or has no line of the app at all. It has not run in CI yet.
- On tvOS, `tests/cli/apple-ui-test.sh tvos` runs `tests/native-device/apple-probe/TVRemoteTests.swift` against the same build: XCUIRemote moves focus, Select opens a screen, Menu goes back one screen per press (held or not) and leaves the app at the root, and Play/Pause reaches `bindMediaKeys`. XCUIRemote has no touch surface, so the glide is covered by unit tests only. It has not run in CI yet.
- On iOS, `tests/cli/apple-ui-test.sh ipad` runs `tests/native-device/apple-probe/KeyboardTests.swift` against the same build on an iPad simulator (`iPad (A16)`, else the newest runtime's first iPad, booted for the test): `typeKey` moves focus with an arrow and Tab, opens a screen with Return, reaches that screen's `onEscape` with Escape and fires a Command-K shortcut. If the simulator raises no `UIPress` for `typeKey` while the scene controller is first responder, the test skips and the step prints a warning. It has not run in CI yet.
- `unit` job: `tests/apple-providers.test.mjs` and `tests/apple-signing.test.mjs`, in Node with fakes. `tests/cli/unit/apple-plist.test.mjs` checks the Info.plist writer on the starter plists and on hand-written ones (comments, nested arrays, the author's own keys), and `tests/apple-services.test.ts` the usage-description gate. `tests/host/native-host.test.ts` checks that `nativeHost` forwards an established history and creates one when the bootstrap supplies none. `tests/apple-remote.test.tsx` drives the Siri Remote binding's recognizers against stand-ins for the tvOS runtime, with a real focus manager, `Modal` and screen history, and its touch-surface pan through glides and coasts on fake timers. `tests/ios-keys.test.tsx` drives the iOS scene controller's press overrides with stand-in `UIPress` sets, with a real focus manager, `Modal`, scene pointer and `keyEvents` service, and `tests/host/ios-keys-launcher.test.ts` checks that `runIOS` wires them. `tests/apple-platform.test.ts` drives `ApplePlatform`'s display link one vsync at a time against stand-ins for Core Animation and UIKit. `tests/native/tv-viewport.test.mjs` and `tests/native/video-surface.test.mjs` cover the tvOS viewport scale, its Reduce Motion observer and the scene layer's opacity around video. `tests/apple-signals.test.ts` drives the colour-scheme, text-preference and memory providers against stand-ins for UIKit, and `tests/host/apple-text-preferences.test.ts` checks that both launchers apply the text size and contrast and stop observing when the app stops.

The feature matrix marks these simulator checks `tested`: they are CI runs on the target. `device` is reserved for recorded runs outside CI, each cited by a record under [`docs/evidence/`](/evidence/README.md); there are no Apple runs of that kind.

What this does not cover:

- No test checks what the scene draws in the simulator. The launch test proves the app starts and the plugin bridge works; the services probe checks the services, not the picture.
- Physical Apple devices are not verified by this project.
- Accessibility semantics are absent on iOS and tvOS; `UIAccessibility` is not implemented.
- Push notifications are not verified end to end.

`apple-artifacts.yml` builds simulator packages when started by hand. It is not part of the tests.
