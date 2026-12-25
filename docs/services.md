# Services (SDK)

A service is a device feature behind a small typed interface, called a port: the clipboard, settings storage, notifications, geolocation. The SDK declares the ports. A host supplies the providers. There is one registry for all of them: `packages/platform/src/sdk/registry.ts`.

Which service is tested on which target is in the [feature matrix](/features.md).

## How the registry works

- A host installs a map of providers once, at start-up, with `installServices`. A provider is the port object itself, or a function that returns it, or a function that returns a promise of it.
- Installing does no work. Nothing is constructed, imported or subscribed until an app first uses that service. An idle scene pays for no service it does not use.
- A service with no installed provider is `unavailable`. SDK functions never fall back to a browser API on their own. On the web it is the web host that installs the browser providers.
- A later install wins over an earlier one for the same service. `installServices` returns a function that removes exactly what that call added.
- Each SDK module adds its ports to the `ServiceProviders` interface by declaration merging. That is why `loadService('clipboard')` is typed once the module that declares `clipboard` is imported.

## Call a service

`error instanceof CapabilityError` is true for every capability error, whichever package made it: the [video package](/video.md) has a class of the same name for its players, and each class recognises the other's errors by their shape (the name `CapabilityError` and a string `capability`).

Most services have SDK functions. Call the function; it finds the port.

```ts
import { writeClipboard } from '@solid-multiplatform/platform/device';
import { CapabilityError } from '@solid-multiplatform/platform/services';

export async function copyLink(url: string): Promise<boolean> {
  try {
    await writeClipboard(url);
    return true;
  } catch (error) {
    if (error instanceof CapabilityError) return false;
    throw error;
  }
}
```

Some services are used through the port itself. Settings storage is one:

```ts
import { loadService } from '@solid-multiplatform/platform/services';

export async function rememberVolume(volume: number): Promise<void> {
  const settings = await loadService('settings');
  await settings.set('volume', String(volume));
}
```

The registry functions, all exported from `@solid-multiplatform/platform/services`:

- `loadService(name)`: a promise of the port. The provider is constructed on first use. Rejects with a `CapabilityError` when no provider is installed.
- `peekService(name)`: the port if it is available without waiting, otherwise `undefined`.
- `useService(name)`: like `peekService`, but throws a `CapabilityError` instead of returning `undefined`.
- `serviceAvailable(name)`: `'available'` or `'unavailable'`. It does not construct the provider.
- `installedServices()`: the sorted names of every installed service.
- `installServices(providers)` and `resetServices()`: for hosts and tests.

## Availability and `CapabilityError`

Check before you draw a button for a feature:

```ts
import { serviceAvailable } from '@solid-multiplatform/platform/services';
// The module that declares the clipboard port.
import '@solid-multiplatform/platform/device';

export const canCopy = () => serviceAvailable('clipboard') === 'available';
```

`CapabilityError` has a `capability` field with the name of the missing service. It is thrown when the service has no provider, and a provider may also throw it for one operation it cannot do on this device.

Availability is not permission. A service can be available and the user can still refuse the prompt.

A few SDK functions degrade on purpose instead of throwing. `share()` copies the payload to the clipboard and resolves with `'copied'` where there is no share sheet. The function's comment in the source says so when it does.

## Permissions

`Permission` is `'granted' | 'denied' | 'prompt' | 'unavailable'`.

- A port that needs the user's consent exposes it. `notifications` has `permission()` and `request()` next to `show()`.
- `createPermissions(providers)` from `@solid-multiplatform/platform/permissions` groups permission ports under names. `query(name)` never prompts. Concurrent `request(name)` calls share one prompt. An unknown name resolves to `'unavailable'`.
- `androidPermission(name)` from `@solid-multiplatform/platform/permissions/android` is the Android port for one manifest permission. The app declares the permission in its manifest; one it does not declare is `'unavailable'`. After a refusal it stays `'prompt'` while Android would still ask again, and is `'denied'` once it would not. Android shows one prompt at a time: requests for one permission share it, and one for another waits its turn.
- Request from a user gesture. Browsers allow the clipboard, the share sheet, fullscreen, file pickers, the notification prompt and the camera and microphone prompts only while handling one. The registry keeps the gesture: when a port is already loaded, the SDK function calls it in the same turn as your call, with no tick in between. The web host installs the gesture-bound providers eagerly for that reason.

## The services

Each name is a key of `ServiceProviders`. The module is where the port is declared; import its subpath to use the SDK functions and get the types.

Declared in `src/sdk/device.ts` (`@solid-multiplatform/platform/device`):

- `clipboard`, `share`, `haptics`, `deviceInfo`, `battery`, `memory`, `keepAwake`, `openExternal`, `orientation`, `systemBars`, `appReview`

Haptics: `impact(style)`, `vibrate(milliseconds)`, `selectionFeedback()` (a tick when a selection changes) and `notificationFeedback('success' | 'warning' | 'error')`. Each one does nothing where `haptics` is `unavailable`. The port's `selection` and `notification` methods are optional, so a port written with only `impact` and `vibrate` still fits; for such a port the SDK plays `impact('light')` for a selection, `impact('heavy')` for an error and `impact('medium')` for any other outcome. That is also what the web provider gets, because the Vibration API can only vibrate for a duration. Android uses `HapticFeedbackConstants.CLOCK_TICK`, `CONFIRM` and `REJECT`. It has no warning constant, so a warning plays the heavy impact. Before API 30 every outcome is an impact. iOS uses `UISelectionFeedbackGenerator` and `UINotificationFeedbackGenerator`.

Declared in `src/sdk/services.ts` (`@solid-multiplatform/platform/services`):

- `settings`, `secureStorage`, `lifecycle`, `connectivity`, `links`, `notifications`, `push`, `jobs`, `request` (see [Network requests](#network-requests))

Media and files:

- `mediaSession`, `fullscreen`, `thumbnails`: `src/sdk/media.ts` (`/media`)
- `videoSurface`: `src/sdk/video.ts` (`/video`). A surface under the scene for a playback engine; `<Video>` of the [video package](/video.md) uses it. `place` takes the node's rectangle and the part of it that is seen (`clip`). The web hosts, the Android, Android TV, iOS and tvOS launchers and the Roku host provide it.
- `videoPlayer`: `packages/video/scene.d.mts` (`@solid-multiplatform/video/scene`). The target's playback engine for `<Video>`; an app made with the CLI gets it installed by its generated entry once it depends on the video package (`platform add video`).
- `audio`: `src/sdk/audio.ts` (`/audio`)
- `mediaCapabilities`: `src/sdk/drm.ts` (`/drm`)
- `camera`, `microphone`: `src/sdk/capture.ts` (`/capture`)
- `fileSystem`, `filePicker`: `src/sdk/files.ts` (`/files`)
- `download`: `src/sdk/download.ts` (`/download`)

Location, sensors and personal data:

- `geolocation`: `src/sdk/geolocation.ts` (`/geolocation`)
- `sensors`: `src/sdk/sensors.ts` (`/sensors`)
- `maps`: `src/sdk/maps.ts` (`/maps`)
- `contacts`: `src/sdk/contacts.ts` (`/contacts`)
- `calendar`: `src/sdk/calendar.ts` (`/calendar`)
- `biometrics`: `src/sdk/biometrics.ts` (`/biometrics`)

App shell:

- `locale`: `src/sdk/i18n.ts` (`/i18n`)
- `colorScheme`: `src/sdk/theme.tsx` (`/theme`)
- `preferences`: `src/sdk/preferences.ts` (`/preferences`). See [Accessibility settings and speech](#accessibility-settings-and-speech)
- `speech`: `src/sdk/a11y.ts` (`/a11y`). See [Accessibility settings and speech](#accessibility-settings-and-speech)
- `keyEvents`: `src/sdk/shortcuts.ts` (`/shortcuts`)
- `launch`: `src/sdk/launch.ts` (`/launch`). `launchReady()` says the launch is complete: the home screen, or the screen a deep link opened, has its content and takes input; `launchReady({ after: 'playback' })` says it is complete once the video plays. `launchDialog('start' | 'end')` marks a dialog the user answers before home (sign-in, profile choice). Both do nothing where `launch` is `unavailable`, so shared app code calls them on every target. Only Roku provides it, as its certification beacons ([Roku](/targets/roku.md#launch-beacons)).
- `menus`: `src/sdk/menus.ts` (`/menus`)
- `updateDelivery`, `updateSource`: `src/sdk/update.ts` (`/update`)

## Memory pressure and connection quality

Two signals for an app that shows many images: how much memory it may hold, and how much it should download.

`deviceMemory()` (`/device`) reports the device's memory and, where the system states it, `appLimitMb`: the memory the system lets this app use. On Android it is the per-app heap limit, `ActivityManager.getMemoryClass()` (`getLargeMemoryClass()` for a `largeHeap` app). On iOS and tvOS it is what the app can still allocate before the system ends it, read at the call (`os_proc_available_memory()`; absent in the simulator, which sets no limit). Elsewhere it is absent.

`onMemoryPressure(listener)` (`/device`) calls `listener('moderate' | 'critical')` each time the system asks the app to free memory, and returns the function that stops it. The host registers with the system only while something listens.

| Host                | `moderate`                                                                                                   | `critical`                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Android, Android TV | `onTrimMemory`: `UI_HIDDEN` (the app's screen left), `BACKGROUND`, `MODERATE`, `RUNNING_MODERATE`            | `onTrimMemory`: `COMPLETE`, `RUNNING_LOW`, `RUNNING_CRITICAL`; `onLowMemory`. Android 14 and later send only `UI_HIDDEN` and `BACKGROUND` |
| iOS, tvOS           |                                                                                                              | UIKit's memory warning                                                                                                                    |
| Roku                | The firmware's general memory level `LOW`                                                                    | The level `CRITICAL`                                                                                                                      |
| Web, desktop        | Never: a browser sends no such event, and the desktop runtime reports none yet. The function returns a no-op |                                                                                                                                           |

On Roku the level handler is set when the memory service is first used and stays, because `get().lowMemory` follows the level; it runs only when the level changes.

`connectionQuality()` (`/services`) says what the system knows about the network in use, or `undefined` where the host has no connectivity service or does not know:

- `metered`: the network may charge by use. Android's metered networks; iOS's expensive paths (cellular, a personal hotspot).
- `saveData`: the user asked apps to use less data. Android's Data Saver (false when the user exempted the app), iOS's Low Data Mode, the browser's Save-Data. Roku has no such setting, so it is false there.
- `constrained`: the link is limited. iOS's Low Data Mode, which Apple calls a constrained path; a browser's effective type of `slow-2g` or `2g`.
- `type`: `wifi`, `cellular`, `ethernet`, `other` or `none`.

A field the system does not report is absent, never a guessed `false`: a browser has no metered flag, and a desktop browser no link type. Download less when any of `metered`, `saveData` or `constrained` is true. The `connectivity` service's subscribers are also called, with the current `online()`, when the quality changes; read `connectionQuality()` in the callback.

| Host                | Quality                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android, Android TV | Read from the active network's `NetworkCapabilities` (`NOT_METERED`, `TEMPORARILY_NOT_METERED` from API 30, the transport) and `getRestrictBackgroundStatus()` when asked. A subscriber holds the default-network callback's `onCapabilitiesChanged` and a receiver of `ACTION_RESTRICT_BACKGROUND_CHANGED`                                                                                                                   |
| iOS, tvOS           | Only from `NWPathMonitor`, which runs while something subscribes: `nw_path_is_expensive`, `nw_path_is_constrained` and the interface. Without a subscriber it is `undefined`: a read starts no monitor, and a path no monitor watches may be out of date                                                                                                                                                                      |
| Web, browser TVs    | `navigator.connection` (Chromium) when asked; its `change` listener exists only while subscribed, and reaches subscribers only when one of the fields changes, not for each new bandwidth estimate. `undefined` without the API                                                                                                                                                                                               |
| Roku                | `roDeviceInfo.GetConnectionType()`: `wifi`, `ethernet` or `none`, with `saveData` false. Asked once on the Task thread when the connectivity service is first used, with `GetInternetStatus()`, so `online()` is the device's answer before anything subscribes; until it comes, `online()` is true and the quality `undefined`. Nothing polls: later changes of reachability come from the firmware's event while subscribed |
| Desktop             | None yet                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Accessibility settings and speech

The user's text size, bold text, contrast and reduced-motion settings reach the framework from the host's `preferences` service. `bindPreferences()` (`/preferences`) reads them once, applies them, and applies them again on each change, until the function it returns is called; `mountApp`, and so `startApp` and every app the CLI builds, calls it before the app's first layout and stops it when the app is disposed. An app that builds its renderer itself (an app from before the component API, a test probe) calls `bindPreferences()` once.

| Setting     | Read it with                              | Android, Android TV                                                            | iOS, tvOS                                                                   | Web, browser TVs                 | Desktop                                                                                  |
| ----------- | ----------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| Text size   | `useTextScale()` (`/i18n`), clamped 0.5-3 | `Configuration.fontScale`                                                      | Dynamic Type: UIKit's scale for body text at the user's size (0.82 to 3.12) | Not exposed to a page            | Not read yet                                                                             |
| Bold text   | `useBoldText()` (`/i18n`)                 | `Configuration.fontWeightAdjustment` above 0 (Android 12 and later)            | Bold Text                                                                   | Not exposed to a page            | Not read yet                                                                             |
| Contrast    | `useHighContrast()` (`/i18n`)             | The contrast level above standard (Android 14 and later) or high-contrast text | Increase Contrast                                                           | `prefers-contrast: more`         | Not read yet                                                                             |
| Less motion | `wantsReducedMotion()` (`/preferences`)   | `ANIMATOR_DURATION_SCALE` 0 (Remove animations)                                | Reduce Motion                                                               | `prefers-reduced-motion: reduce` | The Settings portal on Linux, the client-area animation setting on Windows; not on macOS |

A setting the host cannot read is left out of `get()`, and its signal keeps the value it has, so an app may set it with `setTextScale`, `setBoldText` or `setHighContrast` itself. `wantsReducedMotion()` has one writer, this binding: `ViewportInput.reducedMotion` and `viewport().reducedMotion` are deprecated, and a host's viewport publish no longer changes what animates. The framework's animations follow the setting through the motion policy ([Reduced motion](/essentials/transitions.md#reduced-motion)); an app reads `wantsReducedMotion()`, which a reactive reader follows.

Each provider listens to the system only while it has a subscriber: on Android a component callback (font scale and weight), a content observer on the animator scale, one on high-contrast text (the system's own listener from Android 16), and on Android 14 and later a contrast listener; on iOS and tvOS the four change notifications; in a browser a `change` listener on each media query (`addListener` where a TV browser's `MediaQueryList` is no event target). Roku has no `preferences` service. The Android host's activity handles `fontScale` changes itself, so the text grows in place; a change of Bold Text, and on a phone of the contrast level, recreates the activity, and the app's next mount reads it.

The `speech` service says announcements: `speak(text, { lang, voice, interrupt })` resolves once the phrase is said or handed to the screen reader, `cancel()` stops it, and `active()`, where the host can tell, says whether a screen reader or voice guide is on. The `Announcer` primitive speaks through it and is silent without it; it reads no browser global.

| Host                | Speech                                                                                                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web, browser TVs    | The Web Speech API's `speechSynthesis`, where the browser has it (a browser without it has no `speech` service); a phrase cut off by `cancel()` or an interrupting phrase resolves, and a `network` failure is retried by the announcer. No `active()`: a page cannot tell whether a screen reader runs |
| Android, Android TV | An accessibility event of type `TYPE_ANNOUNCEMENT`, sent only while an accessibility service is on, so TalkBack says it; `interrupt` and `cancel()` interrupt the services. `active()` is a spoken-feedback service enabled. TalkBack chooses the language                                              |
| iOS, tvOS           | `UIAccessibilityAnnouncementNotification` while VoiceOver runs; a phrase that does not interrupt is queued, and `lang` is its speech language. `cancel()` does nothing (VoiceOver has no way to stop an announcement). `active()` is VoiceOver running                                                  |
| Roku, desktop       | None yet                                                                                                                                                                                                                                                                                                |

## Network requests

`request(input, init)` from `@solid-multiplatform/platform/network` sends an HTTP request through the host's `request` service and behaves the same on every target. The port's own `fetch` (`loadService('request')`) is the same function.

```ts
import { request } from '@solid-multiplatform/platform/network';

export async function loadShows(signal: AbortSignal): Promise<unknown> {
  const response = await request('https://api.example.com/shows', {
    timeoutMs: 10_000,
    signal,
  });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}
```

Every host makes the service with `boundedFetch(transport)` from the same module, which gives each request these rules:

- **Deadline.** `timeoutMs` (default 30 000) bounds the whole request, body included. Past it the promise rejects with an error named `TimeoutError`. `Infinity` sets no deadline; a `timeoutMs` that is not a positive number rejects with a `TypeError`.
- **Abort.** When `signal` aborts, the promise rejects at once with the signal's reason, an `AbortError` unless you passed another reason to `abort()`. A signal that is already aborted rejects before anything is sent. The host cancels the transfer where it can (web, desktop); elsewhere (Android, Roku) the transfer runs out and its result is dropped. A request settles once, and never after its abort or its deadline.
- **Redirects.** `redirect: 'follow'` (the default) follows at most 20 redirects. `'error'` rejects a redirect with a `TypeError`. `'manual'` resolves with the redirect itself, its status and `Location` readable, on Android and desktop; a browser instead resolves with an `opaqueredirect` response (status 0, no headers). The Roku firmware has no redirect option, so there `'manual'` and `'error'` reject with a `TypeError` and redirects are the firmware's to follow.
- **Errors.** Every HTTP status resolves (`ok` is false outside 200-299). A request that gets no response (no network, a refused connection, a bad certificate, a body the host cannot send) rejects with a `TypeError`.
- **Headers.** Header names match in any case, in the headers you send and in `response.headers`.
- **Whole responses.** The body is in memory when the promise resolves, so reading it cannot stall past the deadline. This service does not stream; use `download` for large files.
- **Cache.** `cache` selects as in `fetch`: `'default'` uses the host's HTTP cache where it has one, `'no-store'` bypasses it, `'reload'` goes to the network and stores the answer, `'no-cache'` revalidates a stored answer, `'force-cache'` takes a stored answer however old.
- **Nothing left behind.** Once the promise has settled, no timer of the request and no listener on your signal remains.

What carries the request, and which HTTP cache backs `cache`, per host:

| Host                | Transport                                                                                                                                | Cancels in flight | HTTP cache                                                                                                                                                                                                                                                                                                           |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web and browser TVs | The browser's `fetch`; the body is read before the response is given                                                                     | Yes               | The browser's                                                                                                                                                                                                                                                                                                        |
| Android, Android TV | `HttpURLConnection` on NativeScript's worker pool (`org.nativescript.widgets.Async.Http`); redirects followed hop by hop by the provider | No                | `HttpResponseCache`, 64 MiB in the app's cache directory, installed by the first request. The renderer's image and data loads use the same cache, so a poster seen before comes from disk, also after a restart. The cache modes are sent as the `Cache-Control` and `Pragma` request headers `fetch` sends for them |
| Roku                | The firmware's `fetch`                                                                                                                   | No                | None known: the cache modes select nothing                                                                                                                                                                                                                                                                           |
| Desktop             | The runtime's HTTP client                                                                                                                | Yes               | None: every request goes to the network                                                                                                                                                                                                                                                                              |
| iOS, tvOS           | No `request` service yet                                                                                                                 |                   |                                                                                                                                                                                                                                                                                                                      |

Limits of each transport:

- Android: a body is a string, `URLSearchParams`, an `ArrayBuffer` or a view of one; a `Request` that carries a body of its own is refused with a `TypeError` (pass the body in `init`). `PATCH` is refused by `HttpURLConnection`. Only `http:` and `https:` URLs. The response is NativeScript's `Response`; its `text()` and `json()` decode UTF-8 as `fetch` does (the provider replaces the runtime's, which reads one character per byte).
- Roku: a body is a string. The response has `text()`, `json()` and `arrayBuffer()` (the UTF-8 bytes of the text, so a binary body does not survive), no `clone()`, `blob()` or `formData()`, and an empty `statusText`. After a redirect the firmware followed, `url` is the URL requested, `redirected` is false, and the headers include those of the redirect responses, `Location` among them (seen on a TV, [record](evidence/2026-12-24-roku-request.md)).
- Desktop: only `http:` and `https:` URLs.

## Providers on the web

The web host (`src/hosts/web.ts`) installs `webServices` and `webAppServices(namespace)` from `@solid-multiplatform/platform/services/web`. The manifests under `src/hosts/web-services/` list what the browser provides:

- `device.manifest.ts`: `clipboard`, `share`, `openExternal`, `orientation`, `keepAwake`, `notifications`, `memory`, `connectivity`, `systemBars`, `locale`, `colorScheme`, `preferences`, `speech`, `keyEvents` (eager); `haptics`, `deviceInfo`, `battery`, `lifecycle`, `links`, `request` (loaded on first use).
- `media.manifest.ts`: `audio`, `fullscreen`, `filePicker`, `download`, `camera`, `microphone`, `mediaSession` (eager); `thumbnails`, `mediaCapabilities` (loaded on first use).
- `sensors.manifest.ts`: `geolocation`, `sensors`.
- `webAppServices(namespace, worker?)`: `settings` always. With a service worker registration, `notifications` go through the worker, and `push` and `jobs` are present where the worker supports them.

What depends on the browser is decided when the host installs, by `browserDeviceServices(target)` in `device.manifest.ts` (property reads and one media query; nothing is loaded or constructed). A service the browser cannot perform is not installed and reports `unavailable`, instead of doing nothing or throwing on use:

- On a browser TV (`tizen`, `webos`, `vizio`, `ps4`): no `haptics`, `orientation` or `systemBars`.
- `haptics` needs `navigator.vibrate` on a touch screen (`(pointer: coarse)`): Safari has no Vibration API, and a desktop browser can have it without a motor.
- `speech` needs the Web Speech API's `speechSynthesis` and `SpeechSynthesisUtterance` (webOS has neither).
- `keepAwake` needs the Screen Wake Lock API. On Tizen, Samsung's `webapis.appcommon` comes first when the app loads `$WEBAPIS/webapis/webapis.js`: the TV's screen saver is off while keepAwake is held. A browser releases a wake lock when the page is hidden and refuses one to a hidden page; while the app holds keepAwake (`keepAwake(true)` on a hidden page included) the provider asks for it again when the page is shown, with a `visibilitychange` listener that exists only while it is held.

`tests/webgl/services-web.test.tsx` launches the web host in Chromium, Firefox and WebKit and drives the browser from outside the page (offline, the system colour scheme, reduced motion and contrast, the keyboard, a granted permission, a routed request). Each probe also runs against a provider that does nothing, and must fail there.

Not provided in a browser: `appReview`, `secureStorage`, `fileSystem`, `maps`, `updateDelivery`, `updateSource`, `contacts`, `calendar`, `biometrics`, `menus`. They report `unavailable` there. For maps and update delivery the SDK opens a link through `openExternal` instead.

An app with a service worker adds the worker-backed providers itself:

```ts
import { installServices } from '@solid-multiplatform/platform/services';
import { webAppServices } from '@solid-multiplatform/platform/services/web';

export async function installWorkerServices(): Promise<() => void> {
  const registration = await navigator.serviceWorker.ready;
  return installServices(webAppServices('my-app', registration));
}
```

## Providers on other targets

Each other host's launcher installs its own providers when it starts; nothing in them runs until an app uses a service:

- Android and Android TV: `androidServices({ form, app })` from `@solid-multiplatform/platform/services/android`, installed by `runAndroid` and `runAndroidTV`. The services without device evidence need `preview: true` (`ANDROID_PREVIEW_SERVICES`), and background jobs need the app's `jobs`, both passed in the launcher's `services` option. A service that needs a manifest permission or package query (notifications on Android 13 and later, haptics, geolocation, contacts, calendar, biometrics, share, openExternal, maps, filePicker, camera) is there only when the app lists it in `services` of `solid-platform.config.json`, which writes those declarations.
- iOS and tvOS: `appleServices({ form })` (`hosts/nativescript/providers/apple/manifest.ts`), installed by `runIOS` and `runAppleTV`. `keyEvents` listens on the host's key bridge, which the Siri Remote feeds on tvOS and a hardware keyboard on iOS. Biometrics and geolocation are there only when the app's Info.plist has their usage description (`NSFaceIDUsageDescription`, `NSLocationWhenInUseUsageDescription`), the sentence iOS shows when it asks; the build fails when `services` of `solid-platform.config.json` lists one of them without it, and writes the background modes the listed services need.
- Desktop: `desktopServices` (`packages/host-desktop/src/services/manifest.ts`), installed by the desktop host.
- Roku: `rokuServices(namespace, keys)` from `@solid-multiplatform/platform/services/roku`, installed by the Roku host. `lifecycle` reports suspend and resume only in a channel that opts in to Instant Resume (`instantResume`); without it the app is always active and no event comes. `launch` is always there; whether the app or the first frame completes the launch is `rokuHost({ launch })`.
- `mobileServices(namespace, extensions)` from `@solid-multiplatform/platform/services/native` for Android and Apple targets.

Which service is tested on which target is in the [feature matrix](/features.md). `tests/host/contract-matrix-providers.test.ts` runs every launcher with the device faked and fails when the matrix and what they install disagree.

## Add a service

1. Declare the port interface in an SDK module and add it to `ServiceProviders` by declaration merging, as `src/sdk/geolocation.ts` does.
2. Write the SDK function with `withService(name, (port) => ...)` from `src/sdk/registry.ts`. Do not call a browser API from `src/sdk`.
3. Add a provider to a host. On the web, add it to the matching manifest; make it eager only if it needs the user's gesture or a synchronous SDK function reads it.
4. Add a contract test with a fake port (`tests/contract-*.test.ts`), and its row to `docs/features.json`: `tests/host/contract-matrix-providers.test.ts` fails until the rows are the ports and each cell agrees with what the launchers install. Mark a cell `tested` only with a test on that target whose file lists the service in a `feature-matrix verifies:` line, which it may do only if its check fails the job when the service is absent or misbehaves.
