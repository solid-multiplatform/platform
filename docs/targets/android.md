# Android and Android TV

Target names: `android` (phones and tablets), `android-tv`.

## What it is built from

- Backend: the WebGL backend on a native GL surface. The scene is not a WebView.
- Host: a NativeScript app. `nativeHost({ form: 'phone' | 'tv' })` from `hosts/nativescript` is a `HostDefinition`: the generated entry is `startApp(nativeHost(...), App, options)`. The host supplies `keys` through its `KeyBridge` and `text` through the device editor; there is no fake `document`. `runAndroidTV` creates the scene canvas as a **SurfaceView** by default; pass `{ surface: 'texture-view' }` for the old path. On Android phones, the canvas exposes scene controls as virtual Android accessibility nodes. Screen readers can inspect their labels, roles and state and activate enabled controls. Android TV does not yet expose that tree.
- Manifest: `solid-platform build android` (and `android-tv`) writes into `App_Resources/Android/src/main/AndroidManifest.xml` what `solid-platform.config.json` asks for: the permissions, package-visibility queries, FileProvider and activity attributes of the services listed under `services`, and `android:supportsPictureInPicture` for `"video": { "pictureInPicture": true }` on a phone. The manifest is your own file, kept under version control, and NativeScript builds from it where it is, so the build edits it in place and prints one line naming the file and each entry it added. It only adds; an entry the manifest already has stays as written, and a second build changes nothing and prints nothing. A listed service that the target has no provider for is reported and skipped.
- Services: the host installs `androidServices({ form, app })` from `@solid-multiplatform/platform/services/android` when it starts (see `packages/platform/hosts/native-features.md`). An app can still install `mobileServices(namespace, extensions)` from `@solid-multiplatform/platform/services/native`; its providers take precedence for the services it provides. `androidPermission(name)` is in `@solid-multiplatform/platform/permissions/android`.
- Viewport: `runAndroidTV` binds it with `bindTVViewport` (`hosts/nativescript/tv-viewport.mjs`), not the phone's `bindMobileViewport`: a TV has no software keyboard inset or rotation to follow. It reports the window's system-bar and cutout insets in the scene's design units (`Config.rendererOptions.appWidth`×`appHeight`, 1920×1080 by default) and never writes the renderer settings or resizes the scene, so a TV app is scaled as before. The API 36 TV emulator's window has no system-bar or cutout inset, so the safe area there is zero; the host adds no overscan margin of its own. It listens to the root's `layoutChanged` event only.
- CLI target: `targets/android-tv` or `targets/android`, a NativeScript project. Plugins are Gradle modules: `plugin new <name> --android-kind kotlin|sidecar|service|jni`.

## Build

```sh
corepack pnpm build android-tv
```

This runs `ns build android`. The debug APK is at `targets/android-tv/platforms/android/app/build/outputs/apk/debug/app-debug.apk`. You need JDK 21 and the Android SDK; CI installs `platforms;android-36`, `build-tools;36.0.0`, `ndk;28.2.13676358` and `cmake;3.22.1`. `dev` is not available: install the APK with `adb`.

## Refresh rate and frame pacing

The WebGL renderer draws on every vsync when `targetFPS` is 0 (the default); it caps only when an app sets one. On Android the frame comes from NativeScript core's `requestAnimationFrame` (`animation-frame/index.js`), which forwards to `Choreographer.postFrameCallback` (or the runtime's `__postFrameCallback`, also a `Choreographer` callback). The canvas plugin's own GL loop presents through `AChoreographer_postFrameCallback` in `libcanvasnative.so`. Nothing in the host or the renderer posts at a fixed 16.67 ms, and the loop arms a frame only while something needs one.

What is 60 Hz is the **display mode**. Android keeps a window in the display's default mode until the app asks for another: on a 120 Hz panel the window stays at 60 Hz and every vsync is 16.67 ms. The fix is a request, not a different callback:

- `bindAndroidCanvas` calls `bindDisplayRefreshRate` (`hosts/android-tv/refresh-rate.mjs`), which reads the default display's modes and, when one is above 60 Hz, asks the window (`preferredRefreshRate`, `preferredDisplayModeId` and `Window.setFrameRate`) and the canvas SurfaceView's `Surface` for that rate. A panel whose highest mode is 60 Hz (every Android TV measured) is left alone.
- The request is repeated on three events, because a request made once is not enough: a **display-mode change** (the system may land on 60 Hz), and the canvas's **`surfaceCreated`/`surfaceResize`**. A SurfaceView's `Surface` does not exist when the view is built and is recreated on resume; a request that runs before it exists applies to nothing. On a Pixel 7 Pro that was the difference between 60 fps in the app and the panel's own touch boost to 120 Hz.
- `preferredDisplayModeId` is the mode Android enforces: it is not subject to the adaptive policy that leaves an app in the default 60 Hz mode. The mode is chosen at the display's **current resolution**, so asking for a faster mode never resizes the window under the scene. The trade-off is that the panel stays in that mode while the app is visible instead of dropping to its idle rate; an app that would rather keep the low-power idle rate can call `preferDisplayRefreshRate('highest')` only while it animates.
- The frame-rate compatibility follows Android's guidance: `FRAME_RATE_COMPATIBILITY_AT_LEAST` (API 36) is the documented value for "UIs, animations, scrolling and fling", and `FRAME_RATE_COMPATIBILITY_DEFAULT` is the one for anything that is not video before it. `FIXED_SOURCE` is for video content, not for a render loop.
- The `display` service (`src/sdk/display.ts`) reports `getMode().getRefreshRate()` and every supported rate, and notifies through `DisplayManager.DisplayListener`. `preferDisplayRefreshRate(rate | 'highest')` is the same request for apps that need it at runtime.
- The uncapped loop takes its wake-frame nominal from `Platform.framePeriod()` (`AndroidPlatform` returns `1000 / refresh rate`), and follows a mode switch through `Platform.onFramePeriodChange`; frame deltas after that are the real vsync deltas, so an uncapped 120 Hz scene steps 8.33 ms. Idle is unchanged: no animation frame is requested, and the only timer is the one-shot idle maintenance timer.
- The `FPSCounter` shows three numbers that separate a request problem from a slow frame: `FPS`, the frame interval, and **cpu** — the previous frame's own work, from `frameTick`'s `cost`. A frame that misses every other 120 Hz vsync has a 16.7 ms interval but may cost 4 ms; a frame that costs 12 ms cannot be fed at 120 Hz at all. The same panel's rate is read from the display service (`display 120 Hz`). `adb logcat -s SolidRefresh` prints each request and whether the window and surface took it.

Measured on an API 36 phone emulator (`viptv-design-phone`, headless, SwiftShader), one 5 s linear animation and 3 s of idle, frame timestamps taken by wrapping the global `requestAnimationFrame` the loop calls:

| Guest vsync | Frames in 5 s | p50 delta | min / max        | Idle frames |
| ----------- | ------------- | --------- | ---------------- | ----------- |
| 60 Hz       | 294           | 16.67 ms  | 16.67 / 33.33 ms | 0           |
| 120 Hz      | 575           | 8.33 ms   | 8.33 / 16.67 ms  | 0           |

The 120 Hz row used the emulator's `-vsync-rate 120`, which makes the guest display report and run at 120 Hz (`presDeadline 8333333`). The emulator exposes a single display mode, so a real 60 → 120 mode switch on a multi-mode panel was not reproduced there; the request path is covered by the service and loop unit tests.

On a physical Pixel 7 Pro the first version of this request did not take: the developer "show refresh rate" overlay read 120 Hz during touches while the app's own meter stayed at 60 fps. The panel was in its 120 Hz mode (the touch boost), so the app was not being handed 120 vsyncs. The start-up-only request is the likeliest reason — it runs before the SurfaceView's `Surface` exists, and `preferredRefreshRate`/`setFrameRate` with `DEFAULT` are hints the adaptive policy may ignore. The current version re-applies on `surfaceCreated` and pins the exact mode through `preferredDisplayModeId`. The meter's `cpu` figure is what tells the two failure modes apart on the device: a 16.7 ms interval with a 3 ms cost means the rate request still did not land; a 12 ms cost means the frame itself cannot fit 8.33 ms.

## How it is tested

- `android` job (`android.yml`): `tests/cli/android-smoke.sh` creates an `android-tv` app (and, in the second matrix entry, an `android` phone app: `ANDROID_TARGET=android`) with `init`, adds the video package and one plugin of each Android kind, builds it twice, and inspects the APK: the plugin metadata, the video layout resource, and JNI and sidecar libraries for three ABIs. CI passes no emulator serial, so the script stops there. The app is not launched in CI.
- The same script, given an emulator serial, installs the APK, starts it and checks the results of the Kotlin, JNI, service and sidecar plugins and of native playback with captions. That part runs only when you run it yourself.
- `android-services` job (`android.yml`): runs `node tests/native-device/android-probe.mjs verify --form phone` on an API 35 emulator. A failing check fails the workflow. The job checks the phone service cells of the [feature matrix](/features.md) and verifies the phone host's viewport in screenshots (see "System bars and insets on a phone" below).
- `unit` job: `tests/native/*.test.mjs` test the host's GL context options, key mapping, scaling, rotation, the TV viewport, inset reading and HTTP buffering in Node with fakes. `tests/host/native-host.test.ts` checks that `nativeHost` forwards an established history and creates one when the bootstrap supplies none.
- Router history is supplied by the host and kept in memory; an unhandled Back goes one entry back before it leaves the app.
- Back on the phone: the host registers an `androidx.activity.OnBackPressedCallback` and the manifest opts in to predictive back (`android:enableOnBackInvokedCallback="true"`). The callback is enabled only while `HostContext.back.wants()` is true (a handler, an `onBack` on the focus path, screen history below its root); otherwise the system handles the press, which at the root leaves the app with the system's own animation. NativeScript 9.1 registers an always-enabled callback of its own from API 33; the host keeps it from registering (`keepNativeScriptBackCallbackOff` in `hosts/nativescript/back.android.ts`). Below API 33 NativeScript's `onBackPressed` reaches the same callback through `super`. The host commits or cancels with the system's preview and does not animate the scene during the gesture. `tests/host/android-back.test.ts` checks the binding with fakes; the probe's `back` row checks the Back key, the edge swipe with gesture navigation and the root on an emulator. Android TV is unchanged: its Back still arrives through NativeScript's `activityBackPressed` and the TV host's key handler.

The Android TV build job also boots an API 36 TV emulator and runs the service and viewport checks. Its wired Ethernet connection stays active while the connectivity callback is registered and removed.

## System bars and insets on a phone

- **Edge to edge.** NativeScript core (9.1) makes every activity edge to edge when it is created, on every Android version: the window covers the whole display and the bars are transparent (a three-button navigation bar keeps the system's scrim). The host adds nothing to that. A phone target's theme is the television's without `android:windowFullscreen`, so a phone keeps its status bar.
- **Insets.** `hosts/nativescript/android-insets.mjs` reads the system bars, the cutout and the keyboard through AndroidX's `WindowInsetsCompat`, so Android 10 and older report them too. `bindMobileViewport` publishes them as `viewport().insets` on each layout pass and after a rotation; nothing polls.
- **The keyboard.** The activity is `adjustResize`, which `WindowInsetsCompat` needs below Android 11 to see the keyboard. Because the window is edge to edge, Android does not resize it for the keyboard: `viewport().height` stays the window's height and the keyboard is reported once, as `insets.ime.bottom`.
- **Glyphs.** NativeScript also restyles the bars' glyphs for the system's light or dark mode, at start and when it changes; `hosts/android/bar-glyphs.mjs` answers its question with what the app applied through `applySystemBarStyle`.

`verify` checks this from outside the app (`tests/native-device/android-viewport.mjs`): for gesture and three-button navigation, in portrait and both landscapes, the app's `viewport()` must equal the display size and the bar, cutout and keyboard frames that `dumpsys window displays` reports, and a screenshot must show the window's colour behind every inset and the `<SafeArea>` colour filling exactly the rest.

When Android recreates a generated app’s activity, the host disposes the old scene and mounts the app again on a fresh Canvas in the same process. The app’s mounted component state and in-memory navigation history start over. A configuration change handled by the manifest, such as display density, keeps the mounted scene. The viewport check changes navigation modes without restarting the process. `verify --only activityRecreation` also checks the scene in screenshots after changes to the app locale, font scale and display density on phone and TV emulators.

## Device procedures

`node packages/platform/tests/native-device/android-probe.mjs verify --serial <emulator> --form phone|tv` installs the probe app, runs every default service, checks each from outside the app with `adb`, restores what it changed and removes the probe. With `--form tv` it also checks the viewport the host published against `wm size` and the window's inset sources in `dumpsys window`. The runs recorded on 2026-11-18 used an API 36 phone emulator and an API 36 TV emulator: 35 rows each, none failed, twice. Screenshots of a freshly generated starter on both emulators, with its button counting three presses, were taken the same day with `tests/native-device/android-starter.mjs`. The raw output of these runs is not in the repository; a redacted record of each is under [`docs/evidence/`](/evidence/README.md), and those records are the evidence for the `device` cells in the [feature matrix](/features.md).

`packages/platform/tests/performance` holds the Android TV frame-timing procedure. It needs a physical TV and is described in [Performance](/performance.md). `node packages/platform/tests/cli/android-tv-device-check.mjs` reads a device's model and focus state when `ANDROID_SERIAL` is set.

## Not verified

- `keyEvents` on Android TV: the ArrowDown shortcut did not fire on the TV emulator. It stays `preview`. The phone host passes no key target, so `keyEvents` is absent there.
- `camera`, `filePicker` and `biometrics` are written but not device-verified. `request` has no provider because the runtime's `fetch` has no time bound.
- Accessibility semantics are absent on Android and Android TV; `AccessibilityNodeProvider` is not implemented.
- The Android TV frame gate is **not met in the strict sense**. The lost-frame defect is fixed: with the SurfaceView default, three 10-minute mixed passes on a physical TV rendered no frame the compositor failed to latch. A few late latches (6, 6 and 1 two-refresh intervals, clustered at trace start or just after the gallery transition) remain, and the canvas plugin's native frame callback still wakes the main thread 60 times a second while the scene is idle. See [Performance](/performance.md).
