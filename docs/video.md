# Video

`@solid-multiplatform/video` is the optional playback package. An app talks to one interface on every target, the **player contract**, and a different engine does the work on each: Media3 on Android, AVPlayer on iOS and tvOS, the SceneGraph `Video` node on Roku, the browser players on the web, Tizen and Vizio.

Which target plays what, and how that was checked, is in the [feature matrix](/features.md). The contract does not change that: a capability an engine does not have is reported as absent, not hidden.

`<Video>` puts a player in the scene on the web and Android, with an AVPlayer implementation in preview on Apple targets. Web and Android support picture-in-picture where the device and browser allow it. Android also supports opt-in background audio.

## `<Video>`

```tsx
import { Video } from '@solid-multiplatform/video/scene';

<Video
  src="https://example.com/film.m3u8"
  autoplay
  x={160}
  y={90}
  width={1280}
  height={720}
  borderRadius={24}
  onPlayer={(player) => setPlayer(player)}
  onSnapshot={(snapshot) => setPosition(snapshot.position)}
  onError={(error) => setFailure(error)}
>
  <Controls />
</Video>;
```

The host puts a surface **under** the scene and the target's engine fills it. A renderer with `cutout` erases the scene inside the `<Video>` rectangle so the video shows through.

- The node's children, and anything painted after it, draw **over** the video. Controls, captions and a scrim are ordinary scene nodes.
- Where the renderer supports `cutout`, it erases everything painted before the node. This lets a `<Video>` work over an opaque background.
- Only what of the node is seen shows: the part its clipping ancestors and the scene's own edges leave (a scroller's viewport cuts the video off at its edge, and so does the edge of the scene), and nothing while the node's world alpha is 0 (its own `alpha`, or an ancestor's; a fade out shows the video until it ends). A hidden video is not paused: it plays on, sound included, until the app pauses it or unmounts the `<Video>`.
- The scene does not redraw while the video plays. A playing video costs the scene no frames.

| Prop           | Meaning                                                                                                              |
| -------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src`          | A URL, or a [source](#play-something). Changing it loads the new one; without one the player stops.                  |
| `autoplay`     | Play as soon as the source has loaded.                                                                               |
| `borderRadius` | Corner radius of the video: a number, or four.                                                                       |
| `mediaSession` | `{ title, artist?, album?, artwork? }`: puts the player in the system's media controls. See [below](#media-session). |
| `onPlayer`     | Called once with the [player](#the-snapshot), when the surface and the engine exist.                                 |
| `onSnapshot`   | Called with each new snapshot.                                                                                       |
| `onError`      | A load or play that failed, or a host with no video. Without it the failure is an unhandled rejection.               |

Position and size are the node's own props (`x`, `y`, `width`, `height`, flex props), as on a `<view>`. `color` and `shader` belong to the cut and are ignored.

A browser lets a page start a video **with sound** only from a user's gesture. For `autoplay` without one, mute first: `onPlayer={(player) => player.setMuted(true)}`. Otherwise `onError` gets a `PlayerError` with the code `autoplay-blocked`, and the app shows a play button.

### Media session

With `mediaSession`, the player appears in the system's media controls: the lock screen, a notification, a headset's or a remote's keys, a browser's media hub.

```tsx
<Video
  src={film.url}
  mediaSession={{ title: film.title, artist: film.studio, artwork: film.art }}
/>
```

Play, pause, stop and seek from there reach the player, and its state, position and speed are shown there. It goes through the host's `mediaSession` [service](/services.md). Without the prop nothing is wired, and on a host with no such service the prop does nothing. A playing position is not reported on every tick: the system moves it forward itself, and is told when playback starts or stops, changes speed, or jumps.

### Picture-in-picture

```tsx
<Show when={player()?.capabilities.pip}>
  <Button onPress={() => player()!.enterPip().catch(showWhy)}>
    Picture in picture
  </Button>
</Show>
```

`snapshot.pip` is true while the video is in its own window, however it got there or left: the system's own close button counts. Hide the controls that make no sense there.

A browser enters picture-in-picture only while it handles a user's gesture, so call `enterPip` from the press itself. Outside one it rejects with a `PlayerError` whose code is `not-allowed`.

On **Android** the app's activity has to declare that it can be shown small. An app made with the CLI asks for it in `solid-platform.config.json`, and the build writes the manifest entry:

```json
{ "video": { "pictureInPicture": true } }
```

Without it, or on a device without the feature (a TV), `capabilities.pip` is `false`. With it:

- `enterPip()` gives the system the video's shape and the place it is on screen, so the window grows out of the video. `exitPip()` brings the app back to full screen.
- Android shrinks the whole app, not the video. While the mode lasts the video takes the app's window over and the scene is not shown; the host has paused it, so the scene draws nothing there. When the mode ends the scene is back with the video in its place.
- `setAutoPip(true)` (Android 12 and later; `capabilities.autoPip`) lets the system enter by itself when the person leaves the app **while the video plays**. A paused video stays behind.

### Background playback on Android

To let an Android player continue after the user leaves the app, enable it in the app config for the build:

```json
{ "video": { "backgroundPlayback": true } }
```

The CLI adds the Media3 playback service and foreground-service permissions. Enable the setting on a player with `await player.setBackgroundAudio(true)` when `player.capabilities.backgroundAudio` is true. With the setting off, Android pauses playback when the activity stops. A video in picture-in-picture can keep playing.

On the next build, turning the config flags off removes the playback service and picture-in-picture attribute the CLI marked as its own. The foreground-service permissions stay available for other app components. App-authored and older unmarked manifest declarations stay under the app's control.

Media3 owns the system media session while background playback is enabled. Set the title, artist, album, and artwork on `Source.metadata`. For a `<Video>`, its `mediaSession` prop supplies the initial metadata when the source has none. Stopping or disposing the player releases the session.

### Background playback on the web

Web background playback is a preview. The browser decides whether playback keeps going in a hidden tab. The engine reports `capabilities.backgroundAudio: false`, and `setBackgroundAudio()` rejects with a `CapabilityError`.

To check browser behavior, run `corepack pnpm build` from the repository root, then `corepack pnpm --dir apps/gallery exec vite`. Open the URL it prints in a regular browser window with a second tab ready. Open **Watch**, press **Play**, and wait for the clock to reach one second. Switch tabs for two seconds while the clip is audible, then return. Check whether the audio continued and whether the clock advanced. Record the browser, OS, and what happened. Repeat with a minimized window or with the screen locked if those cases matter for your app.

### Picture-in-picture and background playback on iOS

The iOS implementation is in preview. Set `video.pictureInPicture` or `video.backgroundPlayback` in the app config to let the CLI add the corresponding Info.plist settings. The player uses the playback audio category when those features need it. Read `capabilities.pip` and `capabilities.backgroundAudio`, then use the same player methods as on Android.

With the `mediaSession` prop, the host publishes the title, artist, album, and artwork in Now Playing.

### Set-up, once per target

`<Video>` needs two services. The host provides `videoSurface`. The target's engine is the `videoPlayer` service.

**An app made with the CLI needs nothing.** When the app depends on the video package (`solid-platform add video …`), the generated entry of a target installs that target's engine.

An app with entries of its own installs it there, once:

```ts
// main.web.tsx
import { installServices } from '@solid-multiplatform/platform/services';

installServices({
  videoPlayer: () =>
    import('@solid-multiplatform/video/web').then((m) => m.loadWebVideo()),
});
```

Written as a function, the engine is loaded when the first `<Video>` mounts, not at start-up. On the web, hls.js is loaded later still: with the first HLS source that needs it.

| Target                    | `videoSurface`               | `videoPlayer`                                                                                          |
| ------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| Web (WebGL and Canvas 2D) | `webHost`, `canvasHost`      | `webVideo` from `@solid-multiplatform/video/web`                                                       |
| Android, Android TV       | `runAndroid`, `runAndroidTV` | `androidVideo` from `@solid-multiplatform/video/android` (Media3)                                      |
| Tizen, webOS, Vizio, PS4  | the same host as web         | `webVideo` through the TV browser's `<video>` element (TV hardware preview)                            |
| iOS, tvOS                 | `runIOS`, `runAppleTV`       | `appleVideo` or `appleTVVideo` from `@solid-multiplatform/video/apple` (AVPlayer, preview)             |
| Roku                      | `rokuHost`                   | `rokuVideo` from `@solid-multiplatform/video/roku` (the SceneGraph `Video` node, [as below](#on-roku)) |
| Desktop                   | not yet                      | no engine yet                                                                                          |

### On the web

The browser engine plays every source in one `<video>` element per player, kept from one source to the next:

- A media file (MP4, WebM, an audio file) plays in the element.
- HLS plays through [hls.js](https://github.com/video-dev/hls.js) over Media Source Extensions. On Safari, iOS, Tizen and webOS the element's own HLS plays it instead. `createWebVideo({ hls: 'mse' })` or `{ hls: 'native' }` decides for every browser. Alternate audio, subtitles and the qualities of the stream are its tracks.
- DASH plays only where the element has its own; elsewhere `load` rejects with `unsupported-format`.
- `headers` reach every playlist and segment of an HLS stream through hls.js, but a browser does not let a page set `User-Agent`, which is dropped. The element sends no headers, so a media file with `headers`, or HLS through the element's own player, rejects with `unsupported`.
- DRM (`loadWebVideo`) is for media files. HLS or DASH with `drm` rejects with `unsupported`.
- The element has no `crossOrigin`, so a media file plays from a server that sends no CORS headers. hls.js fetches with CORS: an HLS stream it plays needs them.
- Nothing runs per frame, and a paused HLS stream stops loading and holds no hls.js timer.

### On Roku

The Roku host has one SceneGraph `Video` node, a layer of the scene under the app's tree. Its `videoSurface` hands it out, and moves and sizes it to the `<Video>` element; `rokuVideo` plays on it. The `mediaSession` prop gives the remote's Play, Rev and Fwd keys to the player, as on every host.

- **The scene must be transparent over the `<Video>`.** SceneGraph cannot cut the scene open (the Roku renderer has no `cutout`): the video is seen only where nothing of the app is drawn over it. A screen with an opaque background hides it; give the screen no `color`, or leave a hole where the video is. The node's children and later siblings draw over the video as on every host.
- The video plane cannot be clipped: a `<Video>` partly cut off by a clipping ancestor shows whole, and one with nothing of it seen, or at a world alpha of 0, is hidden.
- The surface follows the node when the scene goes idle (the Roku renderer has no frame events): during a move animated on the render thread, the video moves once, to where the move ends, and while an animation loops (a spinner) it stays where it is. The video does not fade with its node: it is hidden once a fade out has ended.
- There is one `Video` node, so one `<Video>` at a time: a second one's `onError` gets a `CapabilityError` with `capability: 'videoSurface'`. Unmount the first to show another.
- Without `<Video>`, take a surface of the service, place it and play on it: `const surface = useService('videoSurface').create(); surface.place({ x: 0, y: 0, width: 1920, height: 1080 }); const player = rokuVideo.create(surface);`. The node shows nothing until it is placed. `createRokuPlayer(surface.container)` is the same player.

The player speaks to the node through the surface's bridge (`hosts/roku/components/SolidVideo.brs`): the commands of one turn go in one write, each numbered, and the host runs every one of them in order, so a quick channel change or two track selections in a row lose nothing.

- The stream format comes from `type`, else from the extension: HLS, DASH, Smooth Streaming (`.ism`), MP4 (`.mp4`, `.m4v`, `.mov`, `.m4a`), Matroska (`.mkv`, `.mka`) and MP3. Any other file, or a URL that names no format and has no `type`, rejects with `unsupported-format`.
- `headers` go with every request of the source, and so do the licence's headers: the node has one set for both.
- `drm.widevine` and `drm.playready` reach the node with their licence URL. `capabilities.drm` lists those the device reports, and both when it has not said. FairPlay is not a Roku key system, and Roku uses no `certificateUrl`.
- `startAt` is where the node opens; there is no seek after the open. The node starts at the key frame at or before it: a file with key frames 8 seconds apart opens at 0 for a `startAt` of 3.
- A paused `load` plays the source muted and hidden until it can play, then pauses it there and shows it: the node's `prebuffer` opens no stream on Roku OS 16. Nothing of it is seen or heard, and the player does not report `playing`.
- `play` at the end plays the source again from its start.
- A live source (`live: true`) has no window and no live edge yet: `seek` and `seekToLive` reject with `unsupported`.
- There is no `rate` and no volume; `setMuted` mutes.
- Captions follow the TV's caption setting until the app selects. `snapshot.textTrack` is the track that shows, or `null`. `selectTextTrack(id)` shows that track and sets the node's `globalCaptionMode`, the device's caption mode, to **On**, as Roku's own player does when a viewer turns captions on; the player does not set it back, on `dispose` or later. `selectTextTrack(null)` hides captions for this source and leaves the setting.

A Video node error is typed by its `errorCode` and `errorInfo`; `error.cause` is `{ errorCode, errorInfo }`:

| Video node error                                                | Code                          |
| --------------------------------------------------------------- | ----------------------------- |
| `errorCode` -6, or a `drmerrcode` in `errorInfo`                | `drm`                         |
| An HTTP status 401 or 403 in the `errorInfo` of category `http` | `unauthorized`, with `status` |
| An HTTP status 404 or 410                                       | `not-found`, with `status`    |
| `errorCode` -1 (HTTP) or -2 (timeout), another status or none   | `network`, with any `status`  |
| `errorCode` -5                                                  | `unsupported-format`          |
| Anything else (-3, -4)                                          | `load-failed`                 |

### Limits

- The surface follows the node from the renderer's frame events. While the node moves (a scroll, an animation) the surface is one frame behind it.
- On Android a clipping ancestor cuts the video off from Android 13 on (`SurfaceControl.Transaction.setCrop`). Before that, the video of a `<Video>` that is partly cut off also shows beside its ancestor where the scene is transparent; an opaque scene covers it.
- The surface takes the box the node is drawn in, scaled with its ancestors. A rotated `<Video>` gets the upright box around it; the video is not rotated.
- A `<Video>` that is hidden (clipped away, or at a world alpha of 0) but still mounted keeps its surface and its player. Unmount it to release them.
- The DOM and Roku renderers omit `cutout`. `<Video>` leaves its node transparent on those backends.

## Get a player

Each target has a factory for its engine. `adaptPlayer` puts the engine behind the contract:

```ts
import { adaptPlayer } from '@solid-multiplatform/video/adapt';
import { createAndroidPlayer } from '@solid-multiplatform/video/android';

const player = adaptPlayer(createAndroidPlayer(host.root));
```

The same call takes `createApplePlayer` (`/apple`). The engine belongs to the player from then on: use it and dispose it through the player only.

On the web the service is already a player: `webVideo.create(surface)` (`/web`) returns one. On Roku, so does `rokuVideo.create(surface)` (`/roku`).

A new engine implements a `Driver` and gets the contract from `createPlayer` (`/player`): the snapshot, the capability checks, the order of loads, and the errors. The driver reports what changed; what it reports for a source that a later `load`, `stop` or `dispose` replaced is ignored.

## Play something

```ts
await player.load({ src: 'https://example.com/film.m3u8', startAt: 42 });
await player.play();

const stop = player.subscribe((snapshot) => {
  console.log(snapshot.state, snapshot.position, snapshot.duration);
});

await player.pause();
await player.seek(120);
await player.dispose();
stop();
```

- `load` resolves when the source can play. It is paused, at `startAt` or at the start. Loading again releases the source before.
- `load(source, { play: true })` opens the source playing, in one command: a channel change never shows it paused on the way. Where the system allows playback only from a gesture, it rejects with `autoplay-blocked` and leaves the source loaded and paused. `<Video autoplay>` loads this way.
- `seek` holds the position inside `snapshot.seekableRange`, and for a live stream no further than `snapshot.liveEdge`.
- `retry()` loads the source again where it was, with the audio and text tracks selected as they were. It plays on if the source was playing or if the failure interrupted playback. It works on a source in `error` or in any loaded state; with no source it rejects with `invalid-state`.
- Every method returns a promise. It resolves when the engine has accepted the command. The snapshot shows the result when the engine gets there, which on some engines is a moment later.
- `play` at the end of a source starts it again from the beginning.
- `stop` releases the source; the player is `idle` and can load again. `dispose` releases the engine; after it every call but `dispose` rejects.

A source is the media itself:

| Field      | Meaning                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `src`      | The URL of a file or a manifest.                                                                    |
| `type`     | The MIME type, when the URL's extension does not say: `application/vnd.apple.mpegurl`, `video/mp4`. |
| `headers`  | Request headers for the media. Needs the `headers` capability.                                      |
| `drm`      | A licence per key system: `{ widevine: { licenseUrl } }`. Needs that system in `capabilities.drm`.  |
| `startAt`  | Where to start, in seconds. Ignored for a live stream: it starts at the live edge.                  |
| `live`     | A hint that the stream is live, for the engine to use before it knows. `snapshot.live` is the fact. |
| `metadata` | Title, artist, album, and artwork for the engine's system media session.                            |

On supported Apple devices, a FairPlay source uses `drm.fairplay` with HTTPS
`certificateUrl` and `licenseUrl` values. The license server receives the
binary SPC in a POST with the supplied license headers and returns a binary CKC.
The simulator exercises clear playback. FairPlay hardware playback needs the
app's certificate and license service.

Media3 can select the video tracks the device reports and use the license server
you give it for Widevine, PlayReady, or Clear Key when the system is available.
Browser apps installed through `loadWebVideo()` probe EME for the available key
systems and play protected direct MP4 or WebM files through the browser. Browser
DRM passes the key system's license message to the supplied server and uses its
response to update the key session.

## The snapshot

`player.snapshot` is everything there is to know about the player. It is immutable: a change makes a new object, and `subscribe` calls its listener once for each new one. The listener is not called at the time of subscribing; read `player.snapshot` for the current value. In a component:

```tsx
const [snapshot, setSnapshot] = createSignal(player.snapshot);
onCleanup(player.subscribe(setSnapshot));
```

| Field                                    | Meaning                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `state`                                  | `idle`, `loading`, `playing`, `paused`, `buffering`, `ended`, `error`, `disposed`             |
| `position`, `duration`, `buffered`       | Seconds. `duration` is `null` while unknown and for a live stream.                            |
| `positionAt`                             | `performance.now()` when `position` was true, in milliseconds.                                |
| `seekableRange`, `seekable`              | `{ start, end }` that `seek` can reach, or `null`; `seekable` says it has some length.        |
| `live`, `liveEdge`                       | The engine found the source live, and where it plays a live stream from.                      |
| `rate`, `volume`, `muted`                | What the app set. They are kept across sources.                                               |
| `audioTracks`, `textTracks`, `qualities` | What the source offers. Tracks the device cannot play are not listed.                         |
| `audioTrack`, `textTrack`, `quality`     | The selected ids. `textTrack` is `null` with captions off, `quality` when the engine chooses. |
| `pip`, `autoPip`, `backgroundAudio`      | Whether the video is in a picture-in-picture window, and the two settings.                    |
| `error`                                  | `{ code, message, status }` while `state` is `error`.                                         |

A player that is not playing schedules nothing: no timer and no poll runs while it is loaded and paused, or idle.

### A progress bar between snapshots

An engine reports the position a few times a second at most. While `state` is `playing`, the position now is

```ts
snapshot.position +
  (snapshot.rate * (performance.now() - snapshot.positionAt)) / 1000;
```

so a progress bar can move on each frame it already draws, without a timer of its own. The core stamps `positionAt` when an engine reports a position or the state changes, and when the rate changes while playing it moves `position` on to that moment, so the clock goes on without a jump.

### Live streams

A live stream has `live` true and `duration` null. With DVR, `seekableRange` is the window the playlist still holds. Its `start` and `end` grow while the stream plays, and `position` and `liveEdge` are on the same timeline. `liveEdge` is a little behind `end`: where the engine plays from without stalling. `seekToLive()` moves to the live edge as the engine knows it at that moment; on a source that is not live it rejects with `unsupported`.

A paused live stream loads nothing, so its snapshot keeps the window and the live edge it had when it paused; `seekToLive()` still goes to the edge as it is now. When it plays again after the window has moved past the paused position, it plays from inside the window: the browser engine from the live edge, the fake player from the window's start. The browser engine reads such a stream again (hls.js 1.7.3 cannot follow its alternate audio into a window that has left everything it held), and the timeline then starts again from the window it reads: `position`, `seekableRange` and `liveEdge` jump together.

| Engine           | Live, window and live edge                                                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser (HLS)    | Read from hls.js's playlist (`liveSyncPosition`, the first fragment). Chromium's `video.seekable` keeps the buffered start, so it is not used.      |
| Browser, file    | `duration` Infinity marks a live stream; the window is `video.seekable`.                                                                            |
| Media3, AVPlayer | Through `adaptPlayer`: a file has `{ 0, duration }`, a live stream no window and no live edge yet, so `seek` and `seekToLive` reject `unsupported`. |
| Roku             | A file has `{ 0, duration }`, a live stream no window and no live edge yet, so `seek` and `seekToLive` reject `unsupported`.                        |

### Playback callback cadence

The contract leaves playback cadence to the engine. These measurements count
subscriber callbacks during a three-second window, half a second after a local
clip (or, for HLS, the local test stream) started playing.

| Engine                        | Callbacks | Window  | Callbacks per second |
| ----------------------------- | --------- | ------- | -------------------- |
| Chromium browser engine, file | 12        | 3.000 s | 4.00                 |
| Chromium browser engine, HLS  | 12        | 3.000 s | 4.00                 |
| Firefox browser engine, file  | 11        | 3.011 s | 3.65                 |
| Firefox browser engine, HLS   | 12        | 3.002 s | 4.00                 |
| Media3 phone emulator         | 3         | 3.002 s | 1.00                 |

The browser engine follows the media element's time events. Media3 polls once
per second during playback. The AVPlayer bridge registers a half-second
observer, and the Roku host reports the position once a second while the node
plays. Apple and Roku still need runtime measurements.

## Capabilities

`player.capabilities` says what this engine can do on this device. Read it before offering a control:

```tsx
<Show when={player.capabilities.pip}>
  <Button onPress={() => player.enterPip()}>Picture in picture</Button>
</Show>
```

| Capability        | Method it gates       |
| ----------------- | --------------------- |
| `rate`            | `setRate`             |
| `volume`          | `setVolume`           |
| `mute`            | `setMuted`            |
| `audioTracks`     | `selectAudioTrack`    |
| `textTracks`      | `selectTextTrack`     |
| `quality`         | `selectQuality`       |
| `headers`         | `load` with `headers` |
| `drm` (a list)    | `load` with `drm`     |
| `pip`             | `enterPip`, `exitPip` |
| `autoPip`         | `setAutoPip`          |
| `backgroundAudio` | `setBackgroundAudio`  |

A gated method on an engine without the capability rejects with a `CapabilityError`, in any state, and changes nothing. `error.capability` is the key in the table.

## Errors

Two kinds, both rejections:

- `CapabilityError`: the engine never does this on this device. It matches `capabilities`.
- `PlayerError`: this operation failed. `error.code` says why, and `error.cause` is the engine's own error.

| Code                 | Meaning                                                          |
| -------------------- | ---------------------------------------------------------------- |
| `aborted`            | A later `load`, `stop` or `dispose` took this operation's place. |
| `invalid-state`      | No source is loaded, or the player is disposed.                  |
| `unsupported`        | The loaded source cannot do this: no such track, not seekable.   |
| `network`            | The connection failed.                                           |
| `unauthorized`       | The origin refused the request.                                  |
| `not-found`          | The URL no longer serves the media: missing, or expired.         |
| `unsupported-format` | The device cannot decode the container or a codec.               |
| `drm`                | The key system refused the licence or could not decrypt.         |
| `autoplay-blocked`   | The browser allows playback only from a user gesture.            |
| `not-allowed`        | The system allows this only from a user gesture, or not now.     |
| `engine-unavailable` | The engine is not part of this build.                            |
| `load-failed`        | The engine could not open or play the source and said no more.   |
| `seek-failed`        | The position is not a number, or the engine could not seek.      |
| `unknown`            | Anything else.                                                   |

A `load` that fails leaves the player in `error` with the same code in `snapshot.error`. An `aborted` operation changes nothing: something newer is already in its place. When an HTTP response failed, `error.status` is its status, on the rejection and in `snapshot.error`. `retry()` loads the source again.

The browser engine types a failure by what failed:

| Failure                                                     | Code                                                                                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| An HTTP response 401 or 403 (playlist, segment, licence)    | `unauthorized`, with `status`                                                                                                                |
| An HTTP response 404 or 410                                 | `not-found`, with `status`                                                                                                                   |
| Another HTTP response of 400 or more                        | `network`, with `status`                                                                                                                     |
| No response                                                 | `network`                                                                                                                                    |
| A playlist or segment hls.js cannot parse, an unknown codec | `unsupported-format`                                                                                                                         |
| A key system error, a licence the key system refuses        | `drm`                                                                                                                                        |
| A media error in hls.js                                     | recovered twice (the second time with the audio codec swapped); one more within 10 s of that is `load-failed`, a later one is recovered anew |

A file the element refuses (`MEDIA_ERR_SRC_NOT_SUPPORTED`) is read once more with a one-byte ranged request to find the status. A 200 there means `unsupported-format`. hls.js retries a failed segment itself, so a short outage does not reach the player.

```ts
import {
  CapabilityError,
  PlayerError,
} from '@solid-multiplatform/video/contract';

try {
  await player.load(source);
} catch (error) {
  if (error instanceof PlayerError && error.code === 'aborted') return;
  throw error;
}
```

There is one `CapabilityError` to an app. The video package and the platform (`@solid-multiplatform/platform/services`) each have a class of that name, because the engines run without the platform, and `error instanceof CapabilityError` is true with either class for the other's errors: what counts is the name `CapabilityError` and a `capability` that is a string. So one `catch` covers a host without a service and a player without a capability.

## Test with the fake player

`createFakePlayer` is a player with no engine. It has every capability unless told otherwise, and its clock moves only when the test says so:

```ts
import { createFakePlayer } from '@solid-multiplatform/video/fake';

const player = createFakePlayer({
  duration: 60,
  textTracks: [{ id: 'en', label: 'English' }],
  capabilities: { pip: false },
  failures: { 'https://example.test/gone.mp4': 'not-found' },
});
await player.load({ src: 'https://example.test/film.mp4' });
await player.play();
player.advance(5);
// player.snapshot.position === 5
```

`live: { [src]: seconds }` makes a source live with a window of that length; `advance` moves its window and its live edge in any loaded state. `player.outage(true)` fails playing and loading with `network` until `player.outage(false)`.

## Check an engine

`playerConformance` returns the cases every player passes, as plain `{ name, run }` objects for any test runner:

```ts
import { playerConformance } from '@solid-multiplatform/video/conformance';

for (const c of playerConformance(harness)) test(c.name, c.run);
```

The harness gives a fresh player, a source that plays, one that cannot be loaded, and `elapse(seconds)`: wait that long on a real engine, step the clock on a simulated one. With `scheduled()`, the suite also checks that a paused player holds no timer. With `missingCode`, it checks the code of the source that cannot be loaded. With `live`, a live source with DVR, it checks the moving window, seeks held in it, the live edge and a pause longer than the window. With `outage: { begin, end }`, it checks that an outage during playback ends in `network` and that `retry` resumes near the position with the tracks kept. In this repository the cases run against the fake player, against the browser engine in Chromium and Firefox with a media file and with an HLS stream (`packages/platform/tests/webgl/video.test.tsx`, `video-stream.test.tsx`), against `NativePlayer` with a simulated driver (`packages/video/tests/contract.test.mjs`) and against the Roku player with a model of the host's BrightScript bridge (`packages/platform/tests/roku-video-contract.test.mjs`, the model in `roku-video-host.mjs`).
